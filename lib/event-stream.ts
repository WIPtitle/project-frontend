import { useEffect, useState, useSyncExternalStore } from "react"
import { getUserMyself } from "@/lib/api"

export type EventStreamState = "closed" | "connecting" | "open" | "error"

const STREAM_URL = "/api/devices-manager-service/events/stream"
const DATA_EVENTS = ["device-group-status", "sensor-status", "device-groups-changed"] as const
const CACHED_EVENTS = new Set<string>(["device-group-status", "sensor-status"])
const RECONNECT_MIN_MS = 1000
const RECONNECT_MAX_MS = 15000
const CLOSE_GRACE_MS = 1000
const DOWN_WARNING_DELAY_MS = 3000
const WATCHDOG_INTERVAL_MS = 2000
const SILENCE_LIMIT_MS = 35000
const RESUME_SILENCE_LIMIT_MS = 20000
const VERIFY_SESSION_MIN_GAP_MS = 10000

export type EventStreamEventName = (typeof DATA_EVENTS)[number] | "sync"
type Handler = (data: unknown, replayed: boolean) => void

const handlers = new Map<string, Set<Handler>>()
const stateListeners = new Set<() => void>()
const resetListeners = new Set<() => void>()
const lastValues = new Map<string, { name: string; data: unknown }>()
let source: EventSource | null = null
let state: EventStreamState = "closed"
let holders = 0
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let closeTimer: ReturnType<typeof setTimeout> | null = null
let watchdog: ReturnType<typeof setInterval> | null = null
let backoff = RECONNECT_MIN_MS
let lastActivity = 0
let hasSynced = false
let lastVerify = 0
let sessionLostHandler: (() => void) | null = null

const setState = (next: EventStreamState) => {
  if (state === next) return
  state = next
  stateListeners.forEach((listener) => listener())
}

const resetValues = () => {
  lastValues.clear()
  resetListeners.forEach((listener) => listener())
}

const emit = (name: string, data: unknown, replayed = false) => {
  handlers.get(name)?.forEach((handler) => handler(data, replayed))
}

const dispatch = (name: string, raw: string) => {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return
  }
  if (CACHED_EVENTS.has(name)) {
    const id = (data as { id?: unknown })?.id
    lastValues.set(`${name}:${id}`, { name, data })
  }
  emit(name, data)
}

const stopSource = () => {
  if (watchdog) clearInterval(watchdog)
  watchdog = null
  if (source) source.close()
  source = null
}

const disconnect = () => {
  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = null
  stopSource()
}

const sessionLost = () => {
  disconnect()
  setState("closed")
  resetValues()
  sessionLostHandler?.()
}

const verifySession = async () => {
  const now = Date.now()
  if (now - lastVerify < VERIFY_SESSION_MIN_GAP_MS) return
  lastVerify = now
  const token = localStorage.getItem("token")
  try {
    await getUserMyself()
  } catch (error) {
    const status = (error as Error & { status?: number })?.status
    if ((status === 401 || status === 403) && holders > 0 && localStorage.getItem("token") === token) sessionLost()
  }
}

const scheduleReconnect = () => {
  if (reconnectTimer) return
  reconnectTimer = setTimeout(connect, backoff)
  backoff = Math.min(backoff * 2, RECONNECT_MAX_MS)
}

const fail = (verify: boolean) => {
  stopSource()
  setState("error")
  resetValues()
  scheduleReconnect()
  if (verify) void verifySession()
}

function connect() {
  reconnectTimer = null
  if (source || holders === 0) return
  const token = localStorage.getItem("token")
  if (!token) {
    setState("closed")
    resetValues()
    sessionLostHandler?.()
    return
  }
  if (state !== "error") setState("connecting")
  lastActivity = Date.now()
  const stream = new EventSource(`${STREAM_URL}?auth_token=${encodeURIComponent(token)}`)
  source = stream
  stream.onerror = () => {
    if (source === stream) fail(true)
  }
  for (const name of DATA_EVENTS) {
    stream.addEventListener(name, (event) => {
      lastActivity = Date.now()
      dispatch(name, (event as MessageEvent).data)
    })
  }
  stream.addEventListener("ping", () => {
    lastActivity = Date.now()
  })
  stream.addEventListener("sync", () => {
    lastActivity = Date.now()
    backoff = RECONNECT_MIN_MS
    const resync = hasSynced
    hasSynced = true
    setState("open")
    if (resync) emit("sync", {})
  })
  watchdog = setInterval(() => {
    if (source === stream && Date.now() - lastActivity > SILENCE_LIMIT_MS) fail(false)
  }, WATCHDOG_INTERVAL_MS)
}

const reconnectNow = (force: boolean) => {
  if (holders === 0) return
  if (source) {
    if (!force && Date.now() - lastActivity <= RESUME_SILENCE_LIMIT_MS) return
    stopSource()
    setState("error")
    resetValues()
  }
  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = null
  backoff = RECONNECT_MIN_MS
  connect()
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => reconnectNow(true))
  window.addEventListener("pageshow", () => reconnectNow(false))
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") reconnectNow(false)
  })
  window.addEventListener("storage", (event) => {
    if (event.key === "token" && !event.newValue && holders > 0) sessionLost()
  })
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
      closeEventStream()
    }, CLOSE_GRACE_MS)
  }
}

export const retainEventStream = retain

export const subscribeEvent = <T>(name: EventStreamEventName, handler: (data: T, replayed: boolean) => void) => {
  const registered = handler as Handler
  let set = handlers.get(name)
  if (!set) handlers.set(name, (set = new Set()))
  set.add(registered)
  if (CACHED_EVENTS.has(name)) {
    lastValues.forEach((entry) => {
      if (entry.name === name) registered(entry.data, true)
    })
  }
  const release = retain()
  return () => {
    set.delete(registered)
    release()
  }
}

export const onEventStreamReset = (listener: () => void) => {
  resetListeners.add(listener)
  return () => {
    resetListeners.delete(listener)
  }
}

export const setEventStreamSessionLostHandler = (handler: (() => void) | null) => {
  sessionLostHandler = handler
}

export function closeEventStream() {
  if (closeTimer) clearTimeout(closeTimer)
  closeTimer = null
  disconnect()
  hasSynced = false
  backoff = RECONNECT_MIN_MS
  setState("closed")
  resetValues()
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
    if (current === "open") {
      setDown(false)
      return
    }
    const timer = setTimeout(() => setDown(true), DOWN_WARNING_DELAY_MS)
    return () => clearTimeout(timer)
  }, [current])
  return down
}
