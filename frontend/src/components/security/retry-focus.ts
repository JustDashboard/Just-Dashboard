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
 * A reader who pressed or focused anything else since is not either.
 */
export function useRetryFocus<K extends string>(
  answered: (key: K) => boolean,
  target: (key: K) => HTMLElement | null | undefined,
): (key: K) => void {
  const pressed = useRef(new Map<K, Element | null>())
  // A reader who presses or focuses anything else after Retry, a click on
  // the page's bare ground included (which leaves the focus on the body),
  // has moved on: their place is theirs, and an answer that lands later
  // does not take it to the row.
  useEffect(() => {
    const movedOn = (event: Event) => {
      const at = event.target instanceof Node ? event.target : null
      for (const [key, button] of pressed.current) {
        if (!button || !at || !button.contains(at)) pressed.current.delete(key)
      }
    }
    document.addEventListener("pointerdown", movedOn, true)
    document.addEventListener("focusin", movedOn, true)
    return () => {
      document.removeEventListener("pointerdown", movedOn, true)
      document.removeEventListener("focusin", movedOn, true)
    }
  }, [])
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
