"use client"

import { useEffect, useRef, useState } from "react"
import { openerOf } from "@/hooks/use-focus-return"

/**
 * Where the keyboard goes when a form or a confirmation closes: back to the
 * control that asked for it.
 *
 * A dialog opened from a button and closed again used to leave focus on the
 * document, so a keyboard reader was sent to the top of the page after every
 * change — and this area is twenty forms. The control is remembered at the
 * press and focused again once the dialog is gone. A press made in a menu
 * names the menu's own button, since the menu's row is gone by then; and a
 * control that the change itself removed (the row of a dropped column, the
 * head of a dropped table) hands the keyboard to the nearest thing that is
 * still there: the open reading's tab, the current row of the tree.
 *
 * If something else has taken the keyboard meanwhile — another dialog, or the
 * dialog's own frame doing this by itself one day — it keeps it.
 */

/** Where focus lands when the control that opened a form is no longer on the page. */
const NEAREST = [
  '[role="tab"][aria-selected="true"]',
  '[data-slot="schema-rail"] a[aria-current="page"]',
  '[data-slot="schema-rail"] button',
]

const SURFACE = '[role="dialog"], [role="alertdialog"], [role="menu"]'

/** The control focused now, as the one to come back to. */
export function currentOpener(): HTMLElement | null {
  return typeof document === "undefined" ? null : openerOf(document.activeElement)
}

/** How long a surface that is closing is waited for, and how long the keyboard is watched after. */
const WAIT = { closing: 12, watching: 20, every: 100 }
let pending: AbortController | undefined

/**
 * Gives the keyboard back to `to` once no dialog or menu is on screen.
 *
 * The control it came from may not be there to take it — its row went with a
 * dropped column — or not yet able to: a maintenance button is off while its
 * command runs. And it may be there now and gone a moment later, when the
 * page reads the table again and the row leaves. So the keyboard is placed,
 * and then watched for a few seconds: whenever it falls to the document, it
 * is put on the nearest thing still standing.
 */
export function returnFocus(to: HTMLElement | null) {
  pending?.abort()
  const watch = new AbortController()
  pending = watch
  const stop = () => watch.abort()
  const options = { capture: true, signal: watch.signal }
  const path = window.location.pathname
  const frame = document.querySelector('[data-slot="schema-browser"]')
  let recipient = to

  // A later menu can open and close between ticks. Its focus is briefly on
  // body before the menu returns it to its own button. Leave it that handoff.
  document.addEventListener("pointerdown", stop, options)
  document.addEventListener("keydown", stop, options)
  window.addEventListener("popstate", stop, options)
  document.addEventListener(
    "focusin",
    (event) => {
      if (event.target !== recipient) stop()
    },
    options,
  )

  const takes = (el: HTMLElement | null | undefined): el is HTMLElement =>
    Boolean(el?.isConnected) && !el!.matches(":disabled")
  const place = () => {
    recipient = takes(to)
      ? to
      : (NEAREST.map((selector) => frame?.querySelector<HTMLElement>(selector)).find(takes) ?? null)
    recipient?.focus({ preventScroll: true })
  }
  let waited = 0
  let watched = 0
  const tick = () => {
    if (watch.signal.aborted) return
    if (path !== window.location.pathname || (frame && !frame.isConnected)) return stop()
    // Only the original closing animation may hold up the first return.
    if (document.querySelector(SURFACE)) {
      if (watched || ++waited > WAIT.closing) return stop()
      window.setTimeout(tick, WAIT.every / 2)
      return
    }
    const held = document.activeElement
    if (!held || held === document.body || held === document.documentElement) place()
    else if (held !== recipient) return stop()
    if (++watched >= WAIT.watching) return stop()
    window.setTimeout(tick, WAIT.every)
  }
  window.setTimeout(tick, 0)
}

/**
 * For a surface that is on the page for as long as `open` is true. Named for
 * what it is (a surface's return, with the schema's nearest fallbacks), so it
 * is not taken for the shared `useFocusReturn` or `useFocusTrail`. The
 * opener is read during the render that opens it — before the surface takes
 * the keyboard — and focused again after the render that closes it.
 *
 * `find` names the control for a surface whose opener cannot be read off the
 * page: a menu opened at a point rather than from a button has no button of
 * its own to return to, and its caller knows which control asked for it.
 */
export function useSurfaceFocusReturn(open: boolean, find?: () => HTMLElement | null) {
  const [was, setWas] = useState(false)
  const [from, setFrom] = useState<HTMLElement | null>(null)
  if (open !== was) {
    setWas(open)
    if (open) setFrom(currentOpener())
  }
  const finder = useRef(find)
  useEffect(() => {
    finder.current = find
  })
  useEffect(() => {
    if (!open) return
    pending?.abort()
    const path = window.location.pathname
    return () => {
      if (path === window.location.pathname) returnFocus(finder.current?.() ?? from)
    }
  }, [open, from])
}
