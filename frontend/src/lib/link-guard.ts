type LinkGuard = (to: URL, link?: HTMLAnchorElement, proceed?: () => void) => boolean
const guards = new Set<LinkGuard>()

// A guarded click stops in capture, before a navigation screen can run
// its link handler. Dismissing the question should reveal the editor.
export const NAVIGATION_HELD = "jd:navigation-held"

// Search opens its results through the router. Give the editor the same
// chance to ask about a draft as it gets on a regular link, before either
// path starts the navigation.
export function holdNavigation(href: string, link?: HTMLAnchorElement, proceed?: () => void) {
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

export function guardLinks(leaves: LinkGuard, ask: (href: string, proceed?: () => void) => void) {
  const guard: LinkGuard = (to, link, proceed) => {
    if (!leaves(to, link)) return false
    const local = to.origin === window.location.origin && !to.pathname.startsWith("//")
    ask(local ? `${to.pathname}${to.search}${to.hash}` : to.href, proceed)
    return true
  }
  if (!guards.size) document.addEventListener("click", intercept, true)
  guards.add(guard)
  return () => {
    guards.delete(guard)
    if (!guards.size) document.removeEventListener("click", intercept, true)
  }
}
