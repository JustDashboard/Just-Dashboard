import type { ComponentType } from "react"
import { FolderClosed, GridSquare, Home } from "@/components/icons"
import { NAV, navMatches, shownFor } from "@/components/shell/nav"
import type { Capability } from "@/lib/types"

/** What the phone's tab bar holds, and which pages it steps aside for. */

export type PhoneTab = {
  href: string
  /** One word, short enough for a quarter of the narrowest phone. */
  label: string
  icon: ComponentType<{ className?: string }>
}

const FIRST: PhoneTab[] = [
  { href: "/", label: "Overview", icon: Home },
  { href: "/deploy", label: "Projects", icon: GridSquare },
  { href: "/files", label: "Files", icon: FolderClosed },
]

/** Rail names too long for a tab. */
const SHORT: Record<string, string> = {
  "/map": "Map",
  "/vms": "Machines",
  "/git": "Git",
  "/remote-desktop": "Desktop",
  "/excalidraw": "Drawings",
  "/proxy": "Proxy",
  "/security": "Security",
  "/dashboard": "Settings",
}

/** The rail's own order: every row of its first list that has a page. */
const RAIL = NAV.flatMap((group) => group.items).flatMap((entry) =>
  entry.href === undefined ? [] : [{ ...entry, href: entry.href }],
)

/**
 * Overview, Projects and Files. One this account may not open, or has put away,
 * gives its place to the next page of the rail that is there, so the bar is as
 * full for a narrow account as for an administrator.
 *
 * The page on screen is not asked about: the rail draws a hidden section while
 * you are in it, but a bar whose tabs change as you move cannot be learnt.
 */
export function phoneTabs(
  hidden: ReadonlySet<string>,
  can: (capability: Capability) => boolean,
): PhoneTab[] {
  const open = RAIL.filter((entry) => shownFor(entry, hidden, "", can))
  const taken = new Set(FIRST.map((tab) => tab.href))
  return FIRST.flatMap((tab) => {
    if (open.some((entry) => entry.href === tab.href)) return tab
    const from = RAIL.findIndex((entry) => entry.href === tab.href)
    const next = [...RAIL.slice(from + 1), ...RAIL.slice(0, from)].find(
      (entry) => open.includes(entry) && !taken.has(entry.href),
    )
    if (!next) return []
    taken.add(next.href)
    return { href: next.href, label: SHORT[next.href] ?? next.title, icon: next.icon }
  })
}

/** The tab this page is under, or `undefined`: it is one of More's. */
export function tabFor(tabs: PhoneTab[], pathname: string) {
  return tabs.find((tab) => navMatches(tab.href, pathname))
}

/** The page above a whole-screen one, or `last`: the one that led here. */
type Leave = "last" | { href: string; label: string }

/**
 * Pages that need all of a phone, by address. `leave` is for one that has no way
 * back in a head of its own, so the shell draws it.
 *
 * A flow says the same of itself (`WholeScreen`, `components/shell/whole-screen.tsx`).
 */
const WHOLE: { at: RegExp; tab?: string; leave?: (match: RegExpExecArray) => Leave }[] = [
  { at: /^\/terminal$/, leave: () => "last" },
  { at: /^\/assistant$/, leave: () => "last" },
  { at: /^(\/deploy\/\d+)\/assistant$/, leave: ([, href]) => ({ href, label: "the project" }) },
  { at: /^(\/databases\/\d+)\/assistant$/, leave: ([, href]) => ({ href, label: "the database" }) },
  { at: /^\/files\/editor$/ },
  { at: /^\/remote-desktop\/(?!new$)[^/]+$/ },
  { at: /^\/excalidraw\/[^/]+$/ },
  { at: /^\/vms\/[^/]+\/[^/]+$/, tab: "console" },
]

export function wholeScreen(pathname: string, tab: string | null): { leave?: Leave } | undefined {
  for (const page of WHOLE) {
    const match = page.at.exec(pathname)
    if (match && (!page.tab || page.tab === tab)) return { leave: page.leave?.(match) }
  }
  return undefined
}
