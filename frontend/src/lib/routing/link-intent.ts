/**
 * The page a link leads to, fetched while the hand is still on its way to pressing it.
 *
 * A page is two things a click otherwise waits for: the router's payload (the names of its
 * scripts) and the scripts themselves, one round trip after the other. Both are the same for
 * every account and every host, so asking early gives nothing away and a page asked for in vain
 * costs a few kilobytes. What is asked for is kept by Next for `staleTimes.static`.
 *
 * One listener on the document rather than a handler per link: a list of forty rows adds
 * nothing, and a link drawn by any component is covered.
 */

/** How long a pointer rests on a link before it counts: less than a click takes, more than a pass over a list. */
export const REST_MS = 60

/** How far a finger may slide, in pixels, and still have pressed what it came down on. */
const SLIP_PX = 10

type LinkLike = {
  href: string
  origin: string
  pathname: string
  search: string
  target: string
  hasAttribute: (name: string) => boolean
}

type Here = { origin: string; pathname: string; search: string }

/** The page of this app a link opens in this tab, or nothing for any other link. */
export function pageOf(link: LinkLike, here: Here) {
  if (link.origin !== here.origin) return undefined
  if (link.target && link.target !== "_self") return undefined
  if (link.hasAttribute("download")) return undefined
  // A file, an export or a stream: the server's to answer, not the router's.
  if (link.pathname.startsWith("/api/")) return undefined
  // The page on show, or a place on it.
  if (link.pathname === here.pathname && link.search === here.search) return undefined
  return link.pathname + link.search
}

type Doc = Pick<Document, "addEventListener" | "removeEventListener">

/** Calls `fetchPage` for each page about to be opened. Returns what stops it. */
export function watchLinkIntent(
  doc: Doc,
  fetchPage: (href: string) => void,
  here: () => Here = () => window.location,
): () => void {
  let resting: ReturnType<typeof setTimeout> | undefined
  let over: Element | null = null
  let pressed: { link: HTMLAnchorElement; x: number; y: number } | undefined

  const linkAt = (event: Event) =>
    (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]") ?? null
  const ask = (link: HTMLAnchorElement) => {
    const page = pageOf(link, here())
    if (page) fetchPage(page)
  }

  const rest = (link: HTMLAnchorElement | null) => {
    clearTimeout(resting)
    if (link) resting = setTimeout(() => ask(link), REST_MS)
  }

  const onOver = (event: PointerEvent) => {
    // A finger is over a link from the moment it comes down, to scroll the list as often as not.
    if (event.pointerType === "touch") return
    const link = linkAt(event)
    if (link === over) return
    over = link
    rest(link)
  }
  const onDown = (event: PointerEvent) => {
    const link = linkAt(event)
    pressed = undefined
    if (!link) return
    // Whether a finger presses or is about to scroll is not known until it is lifted. The browser
    // says it was a scroll, or a hold for the menu, by taking the pointer away (`pointercancel`).
    if (event.pointerType === "touch") {
      pressed = { link, x: event.clientX, y: event.clientY }
      return
    }
    clearTimeout(resting)
    ask(link)
  }
  const onUp = (event: PointerEvent) => {
    const from = pressed
    pressed = undefined
    if (!from || linkAt(event) !== from.link) return
    if (Math.hypot(event.clientX - from.x, event.clientY - from.y) <= SLIP_PX) ask(from.link)
  }
  const onCancel = () => {
    pressed = undefined
  }
  // The Tab key passes over links as a hand does, and stops at the one it wants.
  const onFocus = (event: Event) => rest(linkAt(event))

  const passive = { capture: true, passive: true }
  doc.addEventListener("pointerover", onOver, passive)
  doc.addEventListener("pointerdown", onDown, passive)
  doc.addEventListener("pointerup", onUp, passive)
  doc.addEventListener("pointercancel", onCancel, passive)
  doc.addEventListener("focusin", onFocus, passive)
  return () => {
    clearTimeout(resting)
    doc.removeEventListener("pointerover", onOver, passive)
    doc.removeEventListener("pointerdown", onDown, passive)
    doc.removeEventListener("pointerup", onUp, passive)
    doc.removeEventListener("pointercancel", onCancel, passive)
    doc.removeEventListener("focusin", onFocus, passive)
  }
}
