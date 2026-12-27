import { useCallback, useEffect, useState, type RefObject } from "react"

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
}

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void
}

type FullscreenVideo = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void
  webkitExitFullscreen?: () => void
  webkitDisplayingFullscreen?: boolean
}

export function isFullscreenActive(video?: HTMLVideoElement | null): boolean {
  const doc = document as FullscreenDocument
  return (
    !!doc.fullscreenElement ||
    !!doc.webkitFullscreenElement ||
    !!(video as FullscreenVideo | null | undefined)?.webkitDisplayingFullscreen
  )
}

export function exitFullscreen(video?: HTMLVideoElement | null): void {
  const doc = document as FullscreenDocument
  if (doc.fullscreenElement) {
    void doc.exitFullscreen().catch(() => {})
  } else if (doc.webkitFullscreenElement) {
    void doc.webkitExitFullscreen?.()
  } else if ((video as FullscreenVideo | null | undefined)?.webkitDisplayingFullscreen) {
    ;(video as FullscreenVideo).webkitExitFullscreen?.()
  }
}

function enterFullscreen(container: HTMLElement, video: HTMLVideoElement | null): void {
  const el = container as FullscreenElement
  if (el.requestFullscreen) {
    void el.requestFullscreen({ navigationUI: "hide" }).catch(() => {})
  } else if (el.webkitRequestFullscreen) {
    void el.webkitRequestFullscreen()
  } else {
    const v = video as FullscreenVideo | null
    if (v?.webkitEnterFullscreen && v.readyState >= 1) v.webkitEnterFullscreen()
  }
}

export function useFullscreen(
  containerRef: RefObject<HTMLElement>,
  videoRef: RefObject<HTMLVideoElement>,
) {
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    const sync = () => setIsFullscreen(isFullscreenActive(videoRef.current))
    const onVideoBegin = () => setIsFullscreen(true)
    const onVideoEnd = () => setIsFullscreen(false)
    document.addEventListener("fullscreenchange", sync)
    document.addEventListener("webkitfullscreenchange", sync)
    video?.addEventListener("webkitbeginfullscreen", onVideoBegin)
    video?.addEventListener("webkitendfullscreen", onVideoEnd)
    return () => {
      document.removeEventListener("fullscreenchange", sync)
      document.removeEventListener("webkitfullscreenchange", sync)
      video?.removeEventListener("webkitbeginfullscreen", onVideoBegin)
      video?.removeEventListener("webkitendfullscreen", onVideoEnd)
    }
  }, [videoRef])

  const toggle = useCallback(() => {
    const container = containerRef.current
    if (!container) return
    if (isFullscreenActive(videoRef.current)) exitFullscreen(videoRef.current)
    else enterFullscreen(container, videoRef.current)
  }, [containerRef, videoRef])

  return { isFullscreen, toggle }
}

export function getDialogFullscreenGuards(getVideo: () => HTMLVideoElement | null) {
  const block = (e: Event) => {
    if (isFullscreenActive(getVideo())) e.preventDefault()
  }
  return {
    onEscapeKeyDown: (e: KeyboardEvent) => {
      const video = getVideo()
      if (isFullscreenActive(video)) {
        e.preventDefault()
        exitFullscreen(video)
      }
    },
    onPointerDownOutside: block,
    onInteractOutside: block,
    onFocusOutside: block,
  }
}
