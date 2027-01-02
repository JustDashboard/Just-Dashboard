"use client"

import { useEffectEvent, useLayoutEffect, useState, type RefObject } from "react"
import { breakpointQuery } from "@/lib/breakpoints"

// These browser APIs are newer than the project's DOM types. Neither is required
// for the explicit Cancel, Close and Escape paths to work.
type CloseWatcher = EventTarget & { destroy(): void }
type PhoneWindow = Window & {
  navigation?: EventTarget & {
    currentEntry: { index: number; key: string } | null
    traverseTo(key: string, options: { info: symbol }): { committed: Promise<unknown> }
  }
  CloseWatcher?: new () => CloseWatcher
}
type Navigation = Event & {
  navigationType: string
  destination: { index: number; sameDocument: boolean; key: string }
  signal: AbortSignal
  info?: unknown
}

// A page guard can resume the exact traversal the reader accepted while its
// confirmation is still mounted. Navigation info lives only for that request.
export const CONFIRMED_TRAVERSAL = Symbol("confirmed traversal")

/**
 * WebKit 26.5 moves its history cursor even when a traversal is cancelled.
 * The address and currentEntry stay put, but the next Back skips a page.
 * For that engine let the same-document step finish and return to the exact
 * entry by key. Neither step belongs to the router or creates a new entry.
 */
export function holdTraversal(event: Event) {
  const { destination, signal } = event as Navigation
  const nav = (window as PhoneWindow).navigation
  const origin = nav?.currentEntry?.key
  if (
    window.navigator?.vendor !== "Apple Computer, Inc." ||
    !destination.sameDocument ||
    !destination.key ||
    !origin ||
    !nav?.traverseTo
  ) {
    event.preventDefault()
    return
  }
  const restore = (step: PopStateEvent) => {
    if (nav.currentEntry?.key !== destination.key) return
    step.stopImmediatePropagation()
    const restored = (back: PopStateEvent) => {
      if (nav.currentEntry?.key === origin) back.stopImmediatePropagation()
    }
    window.addEventListener("popstate", restored, { capture: true, once: true })
    void nav.traverseTo(origin, { info: CONFIRMED_TRAVERSAL }).committed.catch(() => {
      window.removeEventListener("popstate", restored, true)
      // If the origin disappeared, let the router read where we landed.
      if (nav.currentEntry?.key === destination.key)
        window.dispatchEvent(new PopStateEvent("popstate", { state: step.state }))
    })
  }
  window.addEventListener("popstate", restore, { capture: true, once: true, signal })
}

type HistoryScope = "back" | "all-traversals"
const layers = new Map<() => void, HistoryScope>()
let stop: (() => void) | undefined

// Navigation is a standalone EventTarget. Chromium can call an earlier
// page guard before a capture listener, so both must recognise this step.
export function isOverlayBack(event: Event) {
  const { navigationType, destination, info } = event as Navigation
  const current = (window as PhoneWindow).navigation?.currentEntry
  return (
    layers.size > 0 &&
    event.cancelable &&
    info !== CONFIRMED_TRAVERSAL &&
    navigationType === "traverse" &&
    destination.sameDocument &&
    current != null &&
    // A one-time result must stay mounted on Forward and longer jumps too.
    // A nested screen can still take the first close request above it.
    (destination.index === current.index - 1 ||
      Array.from(layers.values()).includes("all-traversals"))
  )
}

/**
 * One native watcher for the stack. Android's Back gesture sends a close
 * request; a browser Back button can instead request a history traversal.
 * Never manufacture a history entry: doing that throws away Forward, and a
 * delayed history.back() on close can undo the route a search result opened.
 */
function listen({ navigation, CloseWatcher }: PhoneWindow) {
  const back = () => Array.from(layers.keys()).at(-1)?.()
  const navigate = (event: Event) => {
    if (event.defaultPrevented || !isOverlayBack(event)) return
    holdTraversal(event)
    back()
  }
  navigation?.addEventListener("navigate", navigate)

  // A close request consumes its watcher. The parent may still be open after
  // a confirmation goes away, or a busy form may have declined the request.
  let watcher: CloseWatcher | undefined
  function watch() {
    if (!CloseWatcher || !layers.size) return
    watcher = new CloseWatcher()
    watcher.addEventListener("close", () => {
      back()
      watch()
    })
  }
  watch()
  return () => {
    navigation?.removeEventListener("navigate", navigate)
    watcher?.destroy()
  }
}

export function watchPhoneBack(dismiss: () => void, scope: HistoryScope = "back") {
  layers.set(dismiss, scope)
  stop ??= listen(window)
  return () => {
    layers.delete(dismiss)
    if (layers.size) return
    stop?.()
    stop = undefined
  }
}

// Measure the fixed strips, not the body we are about to resize. A tall
// keyboard, enlarged type or a wrapped command can leave less than one
// input between them. Scroll the entire form in that case.
function fitForm(surface: HTMLElement, body: HTMLElement) {
  const head = body.previousElementSibling
  const foot = body.nextElementSibling
  const room =
    surface.clientHeight -
    (head?.clientHeight ?? 0) -
    (foot?.hasAttribute("data-overlay-footer") ? foot.clientHeight : 0)
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
  const whole = room < Math.max(72, 3.5 * rem)
  surface.toggleAttribute("data-scroll-form", whole)
  return whole ? surface : body
}

function reveal(body: HTMLElement) {
  const field = document.activeElement
  if (!field || field === body || !body.contains(field)) return
  const top = body.getBoundingClientRect().top + body.clientTop
  const bottom = top + body.clientHeight
  const input = field.getBoundingClientRect()
  // Move just the form, leaving the page and the caret inside a tall editor alone.
  if (!input.height || input.height > body.clientHeight) return
  const box = (field.closest('[data-slot="input-group"]') ?? field).getBoundingClientRect()
  const asked = field.closest('[data-slot="field"]')?.getBoundingClientRect()
  // An input alone above the keyboard says neither what it asks for nor what
  // is wrong with the answer. Show the field whole, then without its last
  // lines, then the box, then the input: the most that fits.
  const spans = asked
    ? [
        [asked.top, asked.bottom],
        [asked.top, box.bottom],
        [box.top, box.bottom],
      ]
    : [[box.top, box.bottom]]
  const [from, to] = spans.find(([a, b]) => b - a + 8 <= body.clientHeight) ?? [
    input.top,
    input.bottom,
  ]
  if (to > bottom) body.scrollTop += to - bottom + 4
  else if (from < top) body.scrollTop -= top - from + 4
}

/**
 * A ref on the portalled surface: it may appear a render after open. Android
 * resizes the layout for its keyboard; iOS can resize and pan just the visual
 * viewport. Both must leave the focused field in view.
 */
export function usePhoneOverlay(
  open: boolean,
  onBack: () => void,
  body?: RefObject<HTMLElement | null>,
) {
  const [surface, setSurface] = useState<HTMLElement | null>(null)
  const dismiss = useEffectEvent(onBack)
  useLayoutEffect(() => {
    if (!open || !surface) return
    const phone = window.matchMedia(`${breakpointQuery("sm", "below")}, (pointer: coarse)`)
    const viewport = window.visualViewport
    const scroller = body?.current ?? null
    let unregister: (() => void) | undefined
    let frame = 0
    const focus = () => {
      cancelAnimationFrame(frame)
      if (!scroller) return
      frame = requestAnimationFrame(() => {
        const form = fitForm(surface, scroller)
        if (phone.matches) reveal(form)
      })
    }
    const back = () => {
      // A menu or picker portalled over a form owns Escape before the form.
      const active = document.activeElement
      if (active?.closest("[data-radix-popper-content-wrapper], [data-slot=select-content]")) {
        active.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        )
        return
      }
      if (!surface.querySelector("[data-overlay-footer] [data-pending]")) dismiss()
    }
    const reset = () => {
      cancelAnimationFrame(frame)
      surface.removeAttribute("data-scroll-form")
      surface.style.removeProperty("--overlay-top")
      surface.style.removeProperty("--overlay-height")
      surface.style.removeProperty("--screen-top")
      surface.style.removeProperty("--screen-height")
    }
    const layout = () => {
      if (!phone.matches) {
        if (unregister) {
          unregister()
          unregister = undefined
          reset()
        }
        focus()
        return
      }
      unregister ??= watchPhoneBack(back)
      // Pinch-zoom must still be able to pan across a fixed surface.
      if (viewport && viewport.scale !== 1) {
        reset()
        return
      }
      surface.style.setProperty("--screen-top", `${viewport?.offsetTop ?? 0}px`)
      surface.style.setProperty("--screen-height", `${viewport?.height ?? window.innerHeight}px`)
      surface.style.setProperty("--overlay-top", "calc(var(--screen-top) + var(--safe-top))")
      surface.style.setProperty(
        "--overlay-height",
        "calc(var(--screen-height) - var(--safe-top) - var(--safe-bottom))",
      )
      focus()
    }
    layout()
    const revealFocus = () => {
      if (!phone.matches || !viewport || viewport.scale === 1) focus()
    }
    const resize = new ResizeObserver(revealFocus)
    if (scroller) {
      scroller.addEventListener("focusin", revealFocus)
      resize.observe(surface)
      resize.observe(scroller)
      if (scroller.previousElementSibling) resize.observe(scroller.previousElementSibling)
      if (scroller.nextElementSibling) resize.observe(scroller.nextElementSibling)
      // A validation message can move the field without resizing the scroll area.
      if (scroller.firstElementChild) resize.observe(scroller.firstElementChild)
    }
    phone.addEventListener("change", layout)
    window.addEventListener("resize", layout)
    viewport?.addEventListener("resize", layout)
    viewport?.addEventListener("scroll", layout)
    return () => {
      unregister?.()
      reset()
      resize.disconnect()
      scroller?.removeEventListener("focusin", revealFocus)
      phone.removeEventListener("change", layout)
      window.removeEventListener("resize", layout)
      viewport?.removeEventListener("resize", layout)
      viewport?.removeEventListener("scroll", layout)
    }
  }, [surface, open, body])
  return setSurface
}
