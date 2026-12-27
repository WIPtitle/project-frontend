import { useCallback, useEffect, useState, type RefObject } from "react"

export function isFullscreenActive(): boolean {
  return !!document.fullscreenElement
}

export function exitFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
}

export function useFullscreen(containerRef: RefObject<HTMLElement>) {
  const [supported, setSupported] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    setSupported(document.fullscreenEnabled)
    const sync = () => setIsFullscreen(isFullscreenActive())
    document.addEventListener("fullscreenchange", sync)
    return () => document.removeEventListener("fullscreenchange", sync)
  }, [])

  const toggle = useCallback(() => {
    if (isFullscreenActive()) {
      exitFullscreen()
    } else {
      void containerRef.current?.requestFullscreen({ navigationUI: "hide" }).catch(() => {})
    }
  }, [containerRef])

  return { supported, isFullscreen, toggle }
}

export function getDialogFullscreenGuards() {
  const block = (e: Event) => {
    if (isFullscreenActive()) e.preventDefault()
  }
  return {
    onEscapeKeyDown: (e: KeyboardEvent) => {
      if (isFullscreenActive()) {
        e.preventDefault()
        exitFullscreen()
      }
    },
    onPointerDownOutside: block,
    onInteractOutside: block,
    onFocusOutside: block,
  }
}
