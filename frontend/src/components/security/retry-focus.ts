"use client"

import { useCallback, useEffect, useRef } from "react"

/**
 * Where the focus goes when a Retry is answered. The button is drawn only
 * while its read is unreadable, so the answer it asked for takes it away, and
 * a reader who pressed it from the keyboard was left on the page's body, with
 * Tab starting again from the top. Once the read for a key has answered and
 * the button pressed for it is gone with the focus on nothing, `target` takes
 * it: the row's own link, or the block that now holds the answer. Focus the
 * reader moved elsewhere in the meantime is left where it is, and so is the
 * scroll: a reader who scrolled on while the read was out is not taken back.
 */
export function useRetryFocus<K extends string>(
  answered: (key: K) => boolean,
  target: (key: K) => HTMLElement | null | undefined,
): (key: K) => void {
  const pressed = useRef(new Map<K, Element | null>())
  useEffect(() => {
    for (const [key, button] of pressed.current) {
      if (!answered(key)) continue
      pressed.current.delete(key)
      const active = document.activeElement
      if (button?.isConnected || (active && active !== document.body)) continue
      target(key)?.focus({ preventScroll: true })
    }
  })
  return useCallback((key: K) => {
    pressed.current.set(key, document.activeElement)
  }, [])
}
