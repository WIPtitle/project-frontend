import { useEffect, useState, useSyncExternalStore } from "react"

export type EventStreamState = "closed" | "connecting" | "open" | "error"

const STREAM_URL = "/api/devices-manager-service/events/stream"
const EVENT_NAMES = ["device-group-status", "sensor-status", "device-groups-changed"] as const
const RECONNECT_MIN_MS = 1000
const RECONNECT_MAX_MS = 15000
const CLOSE_GRACE_MS = 1000
const DOWN_WARNING_DELAY_MS = 3000

export type EventStreamEventName = (typeof EVENT_NAMES)[number]
type Handler = (data: unknown) => void

const handlers = new Map<string, Set<Handler>>()
const stateListeners = new Set<() => void>()
let source: EventSource | null = null
let state: EventStreamState = "closed"
let holders = 0
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let closeTimer: ReturnType<typeof setTimeout> | null = null
let backoff = RECONNECT_MIN_MS

const setState = (next: EventStreamState) => {
  if (state === next) return
  state = next
  stateListeners.forEach((listener) => listener())
}

const dispatch = (name: string, raw: string) => {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return
  }
  handlers.get(name)?.forEach((handler) => handler(data))
}

const disconnect = () => {
  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = null
  if (source) source.close()
  source = null
}

const connect = () => {
  reconnectTimer = null
  const token = localStorage.getItem("token")
  if (!token || source) {
    if (!token) setState("closed")
    return
  }
  if (state !== "error") setState("connecting")
  const stream = new EventSource(`${STREAM_URL}?auth_token=${encodeURIComponent(token)}`)
  source = stream
  stream.onopen = () => {
    backoff = RECONNECT_MIN_MS
    setState("open")
  }
  stream.onerror = () => {
    if (source !== stream) return
    stream.close()
    source = null
    setState("error")
    reconnectTimer = setTimeout(connect, backoff)
    backoff = Math.min(backoff * 2, RECONNECT_MAX_MS)
  }
  for (const name of EVENT_NAMES) {
    stream.addEventListener(name, (event) => dispatch(name, (event as MessageEvent).data))
  }
}

const retain = () => {
  holders += 1
  if (closeTimer) clearTimeout(closeTimer)
  closeTimer = null
  if (!source && !reconnectTimer) connect()
  let released = false
  return () => {
    if (released) return
    released = true
    holders -= 1
    if (holders > 0) return
    closeTimer = setTimeout(() => {
      closeTimer = null
      disconnect()
      setState("closed")
    }, CLOSE_GRACE_MS)
  }
}

export const retainEventStream = retain

export const subscribeEvent = <T>(name: EventStreamEventName, handler: (data: T) => void) => {
  const registered = handler as Handler
  let set = handlers.get(name)
  if (!set) handlers.set(name, (set = new Set()))
  set.add(registered)
  const release = retain()
  return () => {
    set.delete(registered)
    release()
  }
}

export const closeEventStream = () => {
  if (closeTimer) clearTimeout(closeTimer)
  closeTimer = null
  disconnect()
  setState("closed")
}

const subscribeState = (listener: () => void) => {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

export const useEventStreamState = () =>
  useSyncExternalStore(
    subscribeState,
    () => state,
    () => "closed" as EventStreamState,
  )

export const useEventStreamDown = () => {
  const current = useEventStreamState()
  const [down, setDown] = useState(false)
  useEffect(() => {
    if (current !== "error") {
      setDown(false)
      return
    }
    const timer = setTimeout(() => setDown(true), DOWN_WARNING_DELAY_MS)
    return () => clearTimeout(timer)
  }, [current])
  return down
}
