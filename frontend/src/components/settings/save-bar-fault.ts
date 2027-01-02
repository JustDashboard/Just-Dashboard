"use client"

import { useCallback, useSyncExternalStore } from "react"

/**
 * Which field holds a form's save, read from the page itself.
 *
 * A field already says it is wrong where it stands (`Field`'s `error`, which
 * sets `aria-invalid`), so the bar reads that instead of asking every form to
 * name the field again. Where the control is not drawn as wrong, or the
 * problem is a section's rather than one control's, the element says so with
 * `data-fault`: `true` keeps its own name, and words are the name.
 */
const FAULT = '[aria-invalid="true"], [data-fault]'
const STOP =
  'a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, [tabindex]:not([tabindex="-1"])'

function firstFault(form: HTMLElement) {
  return Array.from(form.querySelectorAll<HTMLElement>(FAULT)).find((el) => {
    // A hidden view can be reopened. Only skip fields hidden inside the form.
    const hidden = el.closest("[hidden], [inert]")
    return !hidden || !form.contains(hidden)
  })
}

/** The words a reader knows the field by: the label over it, else its accessible name. */
function nameOf(el: HTMLElement) {
  const said = el.dataset.fault
  if (said && said !== "true") return said
  const labelledBy = el.getAttribute("aria-labelledby")?.split(" ") ?? []
  const words =
    (el as HTMLInputElement).labels?.[0]?.textContent ||
    labelledBy.map((id) => document.getElementById(id)?.textContent ?? "").join(" ") ||
    el.getAttribute("aria-label") ||
    ""
  return words.replace(/\s+/g, " ").trim()
}

/**
 * The name of the first field in the form that cannot be saved: empty when
 * none is marked, undefined while the form is not on the page. A field can
 * say it is wrong only once the focus leaves it, with nothing the bar is told
 * about, so the form is watched rather than read when the bar renders.
 */
export function useFaultName(form: HTMLElement | null | undefined) {
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!form) return () => {}
      const observer = new MutationObserver(changed)
      observer.observe(form, {
        subtree: true,
        childList: true,
        attributeFilter: ["aria-invalid", "data-fault", "hidden", "inert"],
      })
      return () => observer.disconnect()
    },
    [form],
  )
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!form) return undefined
      const fault = firstFault(form)
      return fault ? nameOf(fault) : ""
    },
    () => undefined,
  )
}

/** Takes the reader to that field, opening whatever it is folded in; without one, to the form. */
export function showFault(form: HTMLElement) {
  const fault = firstFault(form)
  const target = fault ?? form
  let fold = target.closest("details")
  while (fold) {
    fold.open = true
    fold = fold.parentElement?.closest("details") ?? null
  }
  const stop = target.matches(`${STOP}, [tabindex]`)
    ? target
    : target.querySelector<HTMLElement>(STOP)
  stop?.focus({ preventScroll: true })
  target.scrollIntoView({ block: fault ? "center" : "start", inline: "nearest" })
}
