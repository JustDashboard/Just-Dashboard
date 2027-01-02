import type { SiteSpec } from "@/lib/types"

export const SITE_STEPS = [
  { key: "kind", label: "Kind", question: "What will it serve?" },
  { key: "routing", label: "Routing", question: "Where will it answer?" },
  { key: "review", label: "Review", question: "What will go live?" },
] as const
export type SiteStep = (typeof SITE_STEPS)[number]["key"]

export function siteStep(value: string | null): SiteStep {
  return SITE_STEPS.find((step) => step.key === value)?.key ?? "kind"
}

export function newSiteHref(step: SiteStep, copy: string | null) {
  const params = new URLSearchParams()
  if (copy) params.set("copy", copy)
  if (step !== "kind") params.set("step", step)
  return params.size ? `/proxy/new?${params}` : "/proxy/new"
}

/** The minimum to ask nginx about. The preview is authoritative for syntax and host conflicts. */
export function routeProblem(spec: SiteSpec, nameError?: string) {
  if (!spec.domains.length) return "Enter at least one domain."
  if (!spec.name || nameError) return "Check the file name."
  switch (spec.kind) {
    case "proxy":
      if (spec.pool) {
        if (!spec.pool.servers.some((server) => server.address.trim() && !server.down)) {
          return "Add a server that can take requests."
        }
      } else if (!spec.upstream?.trim()) return "Enter the address of the app."
      break
    case "php":
    case "static":
      if (!spec.root?.trim()) return "Enter the directory to serve."
      if (spec.kind === "php" && !spec.phpSocket?.trim()) return "Choose a PHP-FPM socket."
      break
    case "redirect":
      if (!spec.redirectTo?.trim()) return "Enter the address to redirect to."
  }
}

export function target(spec: SiteSpec) {
  switch (spec.kind) {
    case "proxy":
      if (spec.pool) return spec.pool.servers.map((server) => server.address).join(", ")
      return spec.upstream
    case "redirect":
      return spec.redirectTo
    default:
      return spec.root
  }
}

/**
 * Check ids come from SitePreflight. They identify a path by its match,
 * a pool member by URL and a password file by path. Only return local
 * field ids here, never a selector assembled from server text.
 */
export function checkField(spec: SiteSpec, id: string): string | undefined {
  if (id.startsWith("dns:")) return "site-domains"
  if (id === "key") return "site-key"
  if (id === "cert" || id.startsWith("cert-")) return "site-cert"
  if (id === "root") return "site-root"
  if (id === "auth:" + spec.basicAuthFile) return "site-auth"
  if (id.startsWith("upstream:")) {
    const url = id.slice("upstream:".length)
    if (spec.kind === "php" && url === "unix:" + spec.phpSocket) return "site-php-socket"
    if (spec.kind === "proxy") {
      if (!spec.pool && spec.upstream === url) return "site-upstream"
      const scheme = spec.pool?.scheme ?? "http"
      const member = spec.pool?.servers.findIndex(({ address }) =>
        address.startsWith("unix:") ? address === url : scheme + "://" + address + "/" === url,
      )
      if (member !== undefined && member >= 0) return `site-pool-${member}-address`
    }
  }
  for (const [i, location] of spec.locations.entries()) {
    if (id === "auth:" + location.basicAuthFile) return `site-loc-${i}-auth`
    if (id === "root:" + location.path) return `site-loc-${i}-root`
    if (id === "upstream:" + location.upstream) return `site-loc-${i}-upstream`
  }
}

/** Every id comes from checkField, never from the response as a CSS selector. */
export function checkSection(id: string) {
  if (id.startsWith("site-loc-")) return "paths"
  if (id === "site-auth") return "access"
  if (id === "site-key" || id === "site-cert") return "https"
  return "general"
}

/** A repair can point into a closed disclosure in either form. */
export function focusSiteField(id: string) {
  const input = document.getElementById(id)
  if (!input) return
  let fold = input.closest("details")
  while (fold) {
    fold.open = true
    fold = fold.parentElement?.closest("details") ?? null
  }
  input.focus({ preventScroll: true })
  input.scrollIntoView({ block: "center" })
}
