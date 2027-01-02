type LinkGuard = (to: URL, link?: HTMLAnchorElement, proceed?: () => void) => boolean
type OverlayGuard = (destination?: string) => void
const guards = new Set<LinkGuard>()
const overlays = new Set<OverlayGuard>()

// A guarded click stops in capture, before a navigation screen can run
// its link handler. Dismissing the question should reveal the editor.
export const NAVIGATION_HELD = "jd:navigation-held"

function localDestination(to: URL) {
  if (
    to.origin === window.location.origin &&
    to.pathname.startsWith("/") &&
    !to.pathname.startsWith("//")
  )
    return `${to.pathname}${to.search}${to.hash}`
}

// A draft sheet can continue to a dashboard page after explicit discard.
// One-time results ignore the destination. Never queue a command or a write.
export function holdForOverlay(href?: string) {
  if (!overlays.size) return false
  const ask = Array.from(overlays).at(-1)
  if (!ask) return false
  let destination: string | undefined
  if (href) {
    try {
      destination = localDestination(new URL(href, window.location.href))
    } catch {
      // An invalid link must still be held, even though it cannot be resumed.
    }
  }
  ask(destination)
  window.dispatchEvent(new Event(NAVIGATION_HELD))
  return true
}

// Search opens its results through the router. Give the editor the same
// chance to ask about a draft as it gets on a regular link, before either
// path starts the navigation.
export function holdNavigation(href: string, link?: HTMLAnchorElement, proceed?: () => void) {
  if (holdForOverlay(proceed ? undefined : href)) return true
  if (!guards.size) return false
  const to = new URL(href, window.location.href)
  for (const guard of guards) {
    if (guard(to, link, proceed)) {
      window.dispatchEvent(new Event(NAVIGATION_HELD))
      return true
    }
  }
  return false
}

function intercept(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null
  if (!(link instanceof HTMLAnchorElement)) return
  if (link.target && link.target !== "_self") return
  const href = link.getAttribute("href")
  if (!href || href.startsWith("#") || link.hasAttribute("download")) return
  if (!holdNavigation(link.href, link)) return
  event.preventDefault()
  event.stopImmediatePropagation()
}

function register<T>(group: Set<T>, guard: T) {
  if (!guards.size && !overlays.size) document.addEventListener("click", intercept, true)
  group.add(guard)
  return () => {
    group.delete(guard)
    if (!guards.size && !overlays.size) document.removeEventListener("click", intercept, true)
  }
}

export function guardOverlayLinks(ask: OverlayGuard) {
  return register(overlays, ask)
}

export function guardLinks(leaves: LinkGuard, ask: (href: string, proceed?: () => void) => void) {
  const guard: LinkGuard = (to, link, proceed) => {
    if (!leaves(to, link)) return false
    ask(localDestination(to) ?? to.href, proceed)
    return true
  }
  return register(guards, guard)
}
