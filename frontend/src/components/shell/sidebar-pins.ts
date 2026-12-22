import {
  NAV,
  PERSONAL_NAV,
  PROJECT_NAV,
  PROJECT_SETTINGS_NAV,
  type NavChild,
  type NavEntry,
} from "./nav"

// Only reconstruct links from known destinations. A stored value must never supply
// an arbitrary URL, a search string, a file path or a credential.
const destinations = new Map<string, NavChild>()
function collect(entries: NavEntry[], parent?: string) {
  for (const entry of entries) {
    if (entry.href && !destinations.has(entry.href)) {
      const qualify = parent && ["Alerts", "Traffic", "Configuration"].includes(entry.title)
      destinations.set(entry.href, {
        ...entry,
        title: qualify ? `${parent} · ${entry.title}` : entry.title,
      })
    }
    if (entry.children) collect(entry.children, entry.title)
  }
}
collect(NAV.flatMap((group) => group.items))
collect(PERSONAL_NAV)

export function sidebarPin(path: string, names: Record<string, string> = {}): NavChild | undefined {
  const page = destinations.get(path)
  if (page) return page
  if (typeof path !== "string") return
  const match = /^(\/(deploy|databases)\/([1-9]\d*))(\/.*)?$/.exec(path)
  if (!match) return
  const [, root, kind, id, suffix] = match
  const label =
    typeof names[root] === "string"
      ? names[root]
      : `${kind === "deploy" ? "Project" : "Database"} #${id}`
  if (!suffix) return { href: path, title: label, icon: destinations.get("/" + kind)!.icon }
  if (kind !== "deploy") return
  const child = [...PROJECT_NAV, ...PROJECT_SETTINGS_NAV].find((entry) => entry.path === suffix)
  if (!child) return
  const settings = suffix.startsWith("/settings/") ? "Settings · " : ""
  return { href: path, icon: child.icon, title: `${label} · ${settings}${child.title}` }
}
