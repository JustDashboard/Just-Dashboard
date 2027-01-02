"use client"

import { useSyncExternalStore } from "react"

type Room = { width: number; height: number }

/** Shorter than any keyboard, taller than a browser's own bar coming back. */
const KEYBOARD = 120

/**
 * The keyboard takes height, so use the width to tell which way the phone is
 * held. After a turn the old width is the resting height, even if the field
 * keeps focus when the keyboard is put away. Browser bars can shorten a side.
 */
export function keyboardUp(rest: Room, now: Room, typing: boolean) {
  const turned = Math.abs(now.width - rest.height) < Math.abs(now.width - rest.width)
  return typing && (turned ? rest.width : rest.height) - now.height > KEYBOARD
}

const NO_KEYBOARD = /^(button|checkbox|color|file|image|radio|range|reset|submit)$/

function takesText(element: Element | null) {
  if (element instanceof HTMLInputElement) return !NO_KEYBOARD.test(element.type)
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  )
}

// Android gives the page what the keyboard leaves; an iPhone keeps the page as
// it was and moves only the visual viewport. A pinch narrows that one too.
function room(): Room {
  const visual = window.visualViewport
  const height = visual && visual.scale === 1 ? visual.height : window.innerHeight
  return { width: window.innerWidth, height: Math.min(height, window.innerHeight) }
}

let rest: Room | undefined
let up = false

function subscribe(listener: () => void) {
  if (!window.matchMedia("(pointer: coarse)").matches) return () => {}
  const measure = () => {
    const now = room()
    const typing = takesText(document.activeElement)
    if (!typing || !rest) rest = now
    const next = keyboardUp(rest, now, typing)
    if (next === up) return
    up = next
    listener()
  }
  measure()
  const viewport = window.visualViewport
  window.addEventListener("resize", measure)
  viewport?.addEventListener("resize", measure)
  // The field that is left still holds the focus while this is said, and the
  // tap that left it has not pressed anything yet: a bar that came back now
  // would move the button from under the finger, and the press would be lost.
  const left = () => requestAnimationFrame(measure)
  const entered = () => (takesText(document.activeElement) ? measure() : left())
  document.addEventListener("focusin", entered)
  document.addEventListener("focusout", left)
  return () => {
    up = false
    window.removeEventListener("resize", measure)
    viewport?.removeEventListener("resize", measure)
    document.removeEventListener("focusin", entered)
    document.removeEventListener("focusout", left)
  }
}

/** Whether a touch keyboard covers the foot of the screen. */
export function useSoftKeyboard() {
  return useSyncExternalStore(
    subscribe,
    () => up,
    () => false,
  )
}
