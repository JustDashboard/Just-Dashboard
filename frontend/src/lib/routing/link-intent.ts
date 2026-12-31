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

  const linkAt = (event: Event) =>
    (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]") ?? null
  const ask = (link: HTMLAnchorElement) => {
    const page = pageOf(link, here())
    if (page) fetchPage(page)
  }

  const onOver = (event: Event) => {
    const link = linkAt(event)
    if (link === over) return
    over = link
    clearTimeout(resting)
    if (link) resting = setTimeout(() => ask(link), REST_MS)
  }
  // A finger or a key has no approach to wait out.
  const now = (event: Event) => {
    const link = linkAt(event)
    if (!link) return
    clearTimeout(resting)
    ask(link)
  }

  const passive = { capture: true, passive: true }
  doc.addEventListener("pointerover", onOver, passive)
  doc.addEventListener("pointerdown", now, passive)
  doc.addEventListener("focusin", now, passive)
  return () => {
    clearTimeout(resting)
    doc.removeEventListener("pointerover", onOver, passive)
    doc.removeEventListener("pointerdown", now, passive)
    doc.removeEventListener("focusin", now, passive)
  }
}
