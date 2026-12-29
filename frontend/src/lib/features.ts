import type { SectionKey } from "./sidebar-sections"

export type ServerFeatures = {
  profile: string
  index: boolean
  indexAvailable: boolean
  canManage: boolean
  installProfile: string
}

// The installer's custom choices and the server's validator use these same
// keys. Every choice has its own switch, even when several use the same tool.
export const FEATURES = [
  {
    key: "deploy",
    title: "Deployments",
    detail: "Ship apps from Git or images.",
    tools: ["certbot"],
  },
  { key: "databases", title: "Databases", detail: "Browse data and run queries." },
  {
    key: "proxy",
    title: "Proxy & TLS",
    detail: "Manage domains and certificates.",
    tools: ["certbot"],
  },
  { key: "backups", title: "Backups", detail: "Schedule copies and test restores." },
  {
    key: "git",
    title: "Local Git",
    detail: "Work with repositories on this server.",
    tools: ["git-lfs", "gh"],
  },
  {
    key: "network",
    title: "Network",
    detail: "Manage routes, VPNs and DNS. Experimental.",
    tools: ["tcpdump", "traceroute", "whois"],
  },
  {
    key: "github",
    title: "GitHub",
    detail: "Work with pull requests and issues.",
    tools: ["gh", "git-lfs"],
  },
  {
    key: "vms",
    title: "Virtual machines",
    detail: "Manage local guests and connected cloud instances.",
  },
  {
    key: "remote-desktop",
    title: "Remote Desktop",
    detail: "Connect to a computer. Set up the bridge separately.",
  },
  { key: "excalidraw", title: "Excalidraw", detail: "Sketch and share diagrams." },
  { key: "map", title: "Map", detail: "Explore how services connect." },
  { key: "assistant", title: "Assistant", detail: "Ask about your server using your own model." },
] satisfies { key: SectionKey; title: string; detail: string; tools?: string[] }[]

export type FeatureKey = (typeof FEATURES)[number]["key"]

// This group lives with the other hidden sections so an existing account
// (including one with a hand-picked sidebar) keeps exactly its current tabs.
export const EXTRA_VIEWS = "extra-views"

export function profileHidden(profile: string): Set<string> {
  if (profile === "full") return new Set()
  const enabled = new Set(profile.startsWith("custom:") ? profile.slice(7).split(",") : [])
  return new Set([
    EXTRA_VIEWS,
    ...FEATURES.map(({ key }) => key).filter((key) => !enabled.has(key)),
  ])
}

export function selectionProfile(hidden: ReadonlySet<string>): string {
  const selected = FEATURES.filter(({ key }) => !hidden.has(key))
  if (!selected.length) return "essentials"
  if (selected.length === FEATURES.length && !hidden.has(EXTRA_VIEWS)) return "full"
  return "custom:" + selected.map(({ key }) => key).join(",")
}

// A personal workspace can also hide a core page or change just the tabs.
// Neither of those choices fits an installer preset.
export function workspaceName(hidden: ReadonlySet<string>) {
  if (hidden.size === 0) return "Full"
  const essentials = profileHidden("essentials")
  return hidden.size === essentials.size && [...essentials].every((key) => hidden.has(key))
    ? "Essentials"
    : "Custom"
}

export function profileName(profile: string) {
  return profile === "full" ? "Full" : profile === "essentials" ? "Essentials" : "Custom"
}

export function toggleFeature(hidden: ReadonlySet<string>, key: string) {
  const next = new Set(hidden)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}
