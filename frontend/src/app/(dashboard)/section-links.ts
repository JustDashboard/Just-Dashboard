import { useEffect } from "react"
import { usePathname, useSearchParams } from "next/navigation"

// A fragment can also be a sign-in handoff, an imported library, a legacy
// route or a validation error. Only the stable reading destinations belong
// to the shell. Their pages still decide what the account is allowed to see.
const sections = new Set([
  "coverage",
  "backup-key",
  "allowlist",
  "notices",
  "app-domain",
  "connection",
  "vulnerabilities",
  "data-copies",
  "alerts",
  "previews",
  "build",
  "commands",
  "release-tasks",
  "source",
  "automatic-deployment",
  "runtime",
  "health-checks",
  "project-variables",
  "github-app",
  "firewall-enabled",
  "policy-rules",
  "unknown-hosts",
  "access-lists",
  "suricata-setup",
])

/** Give a heading the keyboard for this visit without making another tab stop. */
export function focusHeading(target: HTMLElement) {
  if (!target.hasAttribute("tabindex")) {
    target.tabIndex = -1
    target.addEventListener("blur", () => target.removeAttribute("tabindex"), { once: true })
  }
  target.focus({ preventScroll: true })
}

function followSection(main: HTMLElement, id: string) {
  const address = location.href
  const controller = new AbortController()
  const { signal } = controller
  let frame = 0
  let watched: HTMLElement | null = null

  function stop() {
    controller.abort()
    changes.disconnect()
    sizes.disconnect()
    cancelAnimationFrame(frame)
    clearTimeout(timeout)
  }

  function check() {
    frame = 0
    if (location.href !== address || !main.isConnected) return stop()
    const section = document.getElementById(id)
    if (!section || !main.contains(section)) return
    // Hold can keep a real, already mounted section out of layout until an
    // earlier request settles. A drawer may also still be closing over it.
    if (watched !== section) {
      sizes.disconnect()
      sizes.observe(section)
      watched = section
    }
    if (
      !section.getClientRects().length ||
      section.hasAttribute("data-section-pending") ||
      section.closest('[inert], [aria-hidden="true"]')
    )
      return
    const heading = section.querySelector<HTMLElement>("h1, h2, h3, h4, [role=heading]")
    stop()
    section.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" })
    focusHeading(heading?.getClientRects().length ? heading : section)
  }

  function schedule() {
    if (!frame && !signal.aborted) frame = requestAnimationFrame(check)
  }

  const sizes = new ResizeObserver(schedule)
  const changes = new MutationObserver(schedule)
  changes.observe(main, {
    childList: true,
    subtree: true,
    attributeFilter: ["id", "aria-hidden", "inert", "data-section-pending"],
  })
  // A sheet opened from the rail hides its siblings up to the portal root.
  for (let parent = main.parentElement; parent; parent = parent.parentElement)
    changes.observe(parent, { attributeFilter: ["aria-hidden", "inert"] })
  // No permanent observer for a section absent on this host or account.
  const timeout = setTimeout(stop, 30_000)
  for (const event of ["wheel", "touchmove", "pointerdown", "keydown"])
    window.addEventListener(event, stop, { signal, capture: true, passive: true })
  schedule()
  return stop
}

/** Follow a section once per arrival, never on the next refresh of its data. */
export function SectionLinks() {
  const path = usePathname()
  const tab = useSearchParams().get("tab")
  useEffect(() => {
    const main = document.querySelector<HTMLElement>("main#content")
    if (!main) return
    let current: string | undefined
    let cancel: (() => void) | undefined
    function follow() {
      const id = location.hash.slice(1)
      if (current === id) return
      cancel?.()
      current = id
      if (main && sections.has(id)) cancel = followSection(main, id)
    }
    // Next links can update just the fragment via pushState. A plain click
    // also covers browsers without the Navigation API and a second press of
    // a link to the section already in the address.
    let frame = 0
    function onLink(event: MouseEvent) {
      if (event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null
      if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute("download"))
        return
      if (link.origin !== location.origin || !sections.has(link.hash.slice(1))) return
      if (link.href === location.href) current = undefined
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(follow)
    }
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    navigation?.addEventListener("currententrychange", follow)
    window.addEventListener("popstate", follow)
    window.addEventListener("hashchange", follow)
    document.addEventListener("click", onLink, true)
    follow()
    return () => {
      cancel?.()
      cancelAnimationFrame(frame)
      navigation?.removeEventListener("currententrychange", follow)
      window.removeEventListener("popstate", follow)
      window.removeEventListener("hashchange", follow)
      document.removeEventListener("click", onLink, true)
    }
  }, [path, tab])
  return null
}
