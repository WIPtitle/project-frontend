"use client"

import { useEffect, useRef, useState, type RefObject } from "react"
import type mpegtsType from "mpegts.js"
import { Loader2, Maximize, Minimize, WifiOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { getCameraLiveState, getCameraLiveUrl, getCameraStreamUrl } from "@/lib/api"
import { useFullscreen } from "@/lib/fullscreen"

type Mpegts = typeof mpegtsType
type MpegtsPlayer = ReturnType<Mpegts["createPlayer"]>
type Status = "connecting" | "playing" | "reconnecting" | "unavailable"

const BACKOFF_START_MS = 300
const BACKOFF_MAX_MS = 5000
const STALL_MS = 5000
const EDGE_LAG_S = 0.6
const EDGE_SEEK_S = 0.15

type LivePlayerProps = {
  ip: string
  videoRef: RefObject<HTMLVideoElement>
}

export function LivePlayer({ ip, videoRef }: LivePlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<Status>("connecting")
  const [legacy, setLegacy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const { isFullscreen, toggle } = useFullscreen(containerRef, videoRef)

  useEffect(() => {
    const current = videoRef.current
    if (!current) return
    const video: HTMLVideoElement = current

    let disposed = false
    let player: MpegtsPlayer | null = null
    let mpegts: Mpegts | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let stallTimer: ReturnType<typeof setInterval> | undefined
    let frameHandle: number | undefined
    let lastFrameAt = 0
    let delay = BACKOFF_START_MS
    let gotFrame = false
    let stateAbort: AbortController | undefined
    let generation = 0

    const onFrame = () => {
      lastFrameAt = Date.now()
      if (!gotFrame) {
        gotFrame = true
        delay = BACKOFF_START_MS
        setStatus("playing")
      }
    }

    const onLoadedData = () => {
      const buffered = video.buffered
      if (buffered.length === 0) return
      const end = buffered.end(buffered.length - 1)
      if (end - video.currentTime > EDGE_LAG_S) video.currentTime = end - EDGE_SEEK_S
    }

    const watchFrames = () => {
      if (typeof video.requestVideoFrameCallback === "function") {
        const tick = () => {
          onFrame()
          frameHandle = video.requestVideoFrameCallback(tick)
        }
        frameHandle = video.requestVideoFrameCallback(tick)
      } else {
        video.addEventListener("timeupdate", onFrame)
      }
      video.addEventListener("loadeddata", onLoadedData, { once: true })
      stallTimer = setInterval(() => {
        if (Date.now() - lastFrameAt > STALL_MS) scheduleReconnect()
      }, 1000)
    }

    const unwatchFrames = () => {
      if (frameHandle !== undefined && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(frameHandle)
      }
      frameHandle = undefined
      video.removeEventListener("timeupdate", onFrame)
      video.removeEventListener("loadeddata", onLoadedData)
      if (stallTimer) clearInterval(stallTimer)
      stallTimer = undefined
    }

    const destroyPlayer = () => {
      unwatchFrames()
      if (player) {
        try {
          player.destroy()
        } catch {}
        player = null
      }
    }

    const startLegacy = () => {
      setLegacy(true)
      try {
        video.src = getCameraStreamUrl(ip)
      } catch {
        setStatus("unavailable")
      }
    }

    const checkUnavailable = async () => {
      stateAbort?.abort()
      stateAbort = new AbortController()
      try {
        const state = await getCameraLiveState(ip, stateAbort.signal)
        if (disposed || !state.enabled) return
        if (state.feeder === "none" && (state.last_rx_age_s === null || state.last_rx_age_s > STALL_MS / 1000)) {
          delay = BACKOFF_MAX_MS
          setStatus("unavailable")
        }
      } catch {}
    }

    function scheduleReconnect() {
      if (disposed || reconnectTimer) return
      destroyPlayer()
      setStatus("reconnecting")
      void checkUnavailable()
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined
        connect()
      }, delay)
      delay = Math.min(delay * 2, BACKOFF_MAX_MS)
    }

    function connect() {
      if (disposed || !mpegts) return
      let url: string
      try {
        url = getCameraLiveUrl(ip)
      } catch {
        scheduleReconnect()
        return
      }
      gotFrame = false
      lastFrameAt = Date.now()
      player = mpegts.createPlayer(
        { type: "mpegts", isLive: true, url, hasAudio: false, hasVideo: true },
        {
          enableWorker: false,
          enableStashBuffer: false,
          liveSync: true,
          liveSyncTargetLatency: 0.5,
          liveSyncMaxLatency: 1.2,
          liveSyncPlaybackRate: 1.2,
          autoCleanupSourceBuffer: true,
        },
      )
      player.on(mpegts.Events.ERROR, scheduleReconnect)
      player.on(mpegts.Events.LOADING_COMPLETE, scheduleReconnect)
      player.attachMediaElement(video)
      watchFrames()
      player.load()
      void player.play()?.catch?.(() => {})
    }

    const start = async (gen: number) => {
      const mod = (await import("mpegts.js")).default
      if (disposed || gen !== generation) return
      if (!mod.getFeatureList().mseLivePlayback) {
        startLegacy()
        return
      }
      let enabled = false
      try {
        const state = await getCameraLiveState(ip)
        enabled = state.enabled
      } catch {}
      if (disposed || gen !== generation) return
      if (!enabled) {
        startLegacy()
        return
      }
      mpegts = mod
      connect()
    }

    const releaseVideo = () => {
      video.pause()
      video.removeAttribute("src")
      video.load()
    }

    const begin = () => {
      generation++
      delay = BACKOFF_START_MS
      setStatus("connecting")
      setLegacy(false)
      void start(generation)
    }

    const pause = () => {
      generation++
      if (reconnectTimer) clearTimeout(reconnectTimer)
      reconnectTimer = undefined
      stateAbort?.abort()
      destroyPlayer()
      releaseVideo()
    }

    const onVisibility = () => {
      if (document.visibilityState === "hidden") pause()
      else begin()
    }

    document.addEventListener("visibilitychange", onVisibility)
    if (document.visibilityState !== "hidden") begin()

    return () => {
      disposed = true
      document.removeEventListener("visibilitychange", onVisibility)
      if (reconnectTimer) clearTimeout(reconnectTimer)
      stateAbort?.abort()
      destroyPlayer()
      releaseVideo()
    }
  }, [ip, attempt, videoRef])

  const onLegacyLoadedData = () => {
    if (legacy) setStatus("playing")
  }
  const onLegacyError = () => {
    if (legacy) setStatus("unavailable")
  }

  return (
    <div
      ref={containerRef}
      className={
        isFullscreen
          ? "relative flex h-full w-full items-center justify-center overflow-hidden bg-black"
          : "relative flex-grow overflow-hidden rounded-lg bg-black"
      }
    >
      <video
        ref={videoRef}
        className="h-full w-full object-contain"
        muted
        autoPlay
        playsInline
        disableRemotePlayback
        onLoadedData={onLegacyLoadedData}
        onError={onLegacyError}
        style={{ pointerEvents: "none", userSelect: "none" }}
      />
      {status === "connecting" && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-zinc-900">
          <Loader2 className="h-8 w-8 animate-spin text-zinc-400" />
        </div>
      )}
      {status === "reconnecting" && (
        <div className="absolute left-3 top-3 z-20 flex items-center gap-2 rounded-md bg-black/70 px-2 py-1 text-xs text-zinc-100">
          <Loader2 className="h-3 w-3 animate-spin" />
          Reconnecting…
        </div>
      )}
      {status === "unavailable" && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-zinc-900">
          <WifiOff className="mb-4 h-12 w-12 text-red-500" />
          <p className="text-zinc-300">Camera stream unavailable</p>
          {legacy && (
            <Button
              onClick={() => setAttempt((n) => n + 1)}
              className="mt-4 bg-zinc-700 text-zinc-50 hover:bg-zinc-600"
            >
              Retry Connection
            </Button>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={toggle}
        aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
        className="absolute bottom-3 right-3 z-20 rounded-md bg-black/60 p-2 text-zinc-50 hover:bg-black/80 focus:outline-none focus:ring-2 focus:ring-ring"
      >
        {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
      </button>
    </div>
  )
}
