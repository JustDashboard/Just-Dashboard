import {
  ApiKey,
  Archive,
  Traffic,
  Bell,
  Box,
  Clock,
  ClockRewind,
  CloudUpload,
  Cpu,
  Crosshair,
  Database,
  DesktopDevice,
  FileText,
  FirewallCheck,
  FolderOpen,
  GitBranch,
  GitHubMark,
  Globe,
  GridMasonry,
  GridSquare,
  Hash,
  Home,
  Inspect,
  Key,
  Layers,
  Lifebuoy,
  Link,
  Rocket,
  LineChart,
  Linked,
  ListOrdered,
  Location,
  LockClosed,
  Logs,
  Monitoring,
  Monorepo,
  NetworkDevice,
  Notes,
  Puzzle,
  Route,
  Router,
  Rss,
  SecureConnection,
  Servers,
  SettingsGear,
  SettingsSliders,
  Shield,
  ShieldCheck,
  ShieldOff,
  SignIn,
  Sparkles,
  Terminal,
  TerminalWindow,
  ServerMap,
  Topology,
  UserSettings,
  Users,
  Warning,
  Wrench,
  ArrowLeftRight,
  Plus,
  Hub,
} from "@/components/icons"
import { DockerGlyph, Pm2Glyph } from "@/components/product-logo"
import type { Capability } from "@/lib/types"
import { sectionOf, type SectionKey } from "@/lib/sidebar-sections"
import { ExcalidrawGlyph } from "@/components/boards/glyphs"

/**
 * Every destination in the product, once.
 *
 * The sidebar draws it and the command palette searches it. It used to live
 * in `app-sidebar.tsx`
 * beside the markup that rendered it; it is a file of its own now because the
 * rail is no longer the only thing that walks it — a section opens a panel of
 * its own pages, a group opens a panel of sections, and the deployment section
 * opens a third level for one project, so the lists have readers that are not
 * the rail.
 */

export type NavChild = {
  title: string
  href: string
  icon: React.ComponentType<{ className?: string }>
  /** Hidden unless the signed-in role holds this capability. */
  capability?: Capability
  /**
   * Drawn only while this server is linked to a Just Hub, or while you are on
   * it. An unlinked server's rail is exactly what it was before hubs existed;
   * administrators can still find it by name, and the hub's Connect button
   * opens it directly.
   */
  hubLink?: boolean
  /**
   * What the page reads that a server may not have. Streams and Configuration
   * are nginx's module and nginx's directory: on a server whose sites the
   * Caddy ingress serves they open on an absence screen, so the rail leaves
   * them out once the proxy's status says nginx is not there. The address
   * still opens the page, and the rail draws the row while you are on it.
   */
  needs?: "nginx"
  /**
   * The heading this page sits under in its section's panel, for a section
   * with more pages than a reader scans as one list. Pages that share one
   * stand together; a page with none opens the panel above every heading.
   */
  group?: string
}

/**
 * A section's pages as the rail draws them: the ungrouped ones first under no
 * heading, then each heading's in the order the section lists them.
 */
export function groupedChildren<T extends { group?: string }>(
  children: T[],
): { label?: string; items: T[] }[] {
  const groups: { label?: string; items: T[] }[] = []
  for (const child of children) {
    const last = groups.at(-1)
    if (last && last.label === child.group) last.items.push(child)
    else groups.push({ label: child.group, items: [child] })
  }
  return groups
}

export type NavItem = {
  group?: string
  title: string
  href: string
  icon: React.ComponentType<{ className?: string }>
  /** Hidden unless the signed-in role holds this capability. */
  capability?: Capability
  /** See `NavChild.hubLink`. */
  hubLink?: boolean
  /** See `NavChild.needs`. */
  needs?: "nginx"
  /**
   * A feature large enough to be several pages. The row opens a panel holding
   * exactly these, and the first of them is the section's own landing page —
   * named for what it shows ("Browse", "Live", "Version"), not "Overview",
   * wherever the section has a better word for it.
   */
  children?: NavChild[]
}

/**
 * Several entries that belong together, behind one row. Unlike a section it is
 * not a page: there is nothing that is "Monitoring" as such, only Metrics,
 * Processes and Logs, so pressing it opens its panel and leaves the page where
 * it is. An entry inside may itself be a section, which is the one way the
 * rail gets a third level outside a deployment.
 */
export type NavGroup = {
  title: string
  href?: undefined
  icon: React.ComponentType<{ className?: string }>
  capability?: Capability
  children: NavItem[]
}

/** Anything the rail can go into, and what its lists are made of. */
export type NavEntry = NavItem | NavGroup

/** Keep the same order in the rail, workspace editor and command search. */
export const NAV: { label: string; items: NavEntry[] }[] = [
  {
    label: "Server",
    items: [
      { title: "Overview", href: "/", icon: Home },
      {
        title: "Monitoring",
        icon: Monitoring,
        children: [
          { title: "Metrics", href: "/metrics", icon: LineChart, group: "Performance" },
          {
            title: "Alerts",
            href: "/metrics/alerts",
            icon: Bell,
            capability: "system.admin",
            group: "Performance",
          },
          { title: "Processes", href: "/processes", icon: ListOrdered, group: "Workloads" },
          { title: "Services", href: "/processes/services", icon: Servers, group: "Workloads" },
          { title: "PM2", href: "/processes/pm2", icon: Pm2Glyph, group: "Workloads" },
          {
            title: "Scheduled tasks",
            href: "/processes/scheduled",
            icon: Clock,
            group: "Workloads",
          },
          { title: "Logs", href: "/logs", icon: Logs, group: "Diagnostics" },
        ],
      },
      { title: "Server map", href: "/map", icon: ServerMap },
    ],
  },
  {
    label: "Apps & code",
    items: [
      {
        title: "Deployments",
        href: "/deploy",
        icon: Rocket,
        children: [
          { title: "Projects", href: "/deploy", icon: GridMasonry, group: "Projects" },
          { title: "Templates", href: "/deploy/templates", icon: Layers, group: "Projects" },
          {
            title: "Credentials",
            href: "/deploy/credentials",
            icon: Key,
            capability: "system.admin",
            group: "Configuration",
          },
          {
            title: "Shared variables",
            href: "/deploy/variables",
            icon: Linked,
            group: "Configuration",
          },
          {
            title: "Secret stores",
            href: "/deploy/secret-stores",
            icon: LockClosed,
            group: "Configuration",
          },
          {
            title: "Notifications",
            href: "/deploy/notifications",
            icon: Bell,
            group: "Integrations",
          },
          { title: "Log drains", href: "/deploy/drains", icon: Logs, group: "Integrations" },
        ],
      },
      {
        title: "Docker",
        href: "/docker",
        icon: DockerGlyph,
        children: [
          { title: "Overview", href: "/docker", icon: GridSquare },
          { title: "Containers", href: "/docker/containers", icon: Box },
          { title: "Stacks", href: "/docker/stacks", icon: GridMasonry },
          { title: "Images", href: "/docker/images", icon: Layers },
          { title: "Volumes", href: "/docker/volumes", icon: Database },
          { title: "Networks", href: "/docker/networks", icon: NetworkDevice },
          { title: "Events", href: "/docker/events", icon: Rss },
        ],
      },
      { title: "Virtual machines", href: "/vms", icon: Layers, capability: "read" },
      {
        title: "Databases",
        href: "/databases",
        icon: Database,
        children: [
          { title: "Databases", href: "/databases", icon: Layers },
          { title: "Database map", href: "/databases/map", icon: Route },
          {
            title: "Add a database",
            href: "/databases/new",
            icon: Plus,
            capability: "system.admin",
          },
        ],
      },
      { title: "Local Git", href: "/git", icon: GitBranch },
      { title: "GitHub", href: "/github", icon: GitHubMark },
    ],
  },
  {
    label: "Workspace",
    items: [
      { title: "Terminal", href: "/terminal", icon: Terminal, capability: "terminal" },
      { title: "Files", href: "/files", icon: FolderOpen },
      {
        title: "Remote Desktop",
        href: "/remote-desktop",
        icon: TerminalWindow,
        capability: "system.admin",
      },
      { title: "Assistant", href: "/assistant", icon: Sparkles },
      { title: "Excalidraw", href: "/excalidraw", icon: ExcalidrawGlyph },
    ],
  },
  {
    label: "Networking",
    items: [
      {
        title: "Network",
        href: "/network",
        icon: Topology,
        children: [
          { title: "Overview", href: "/network", icon: GridSquare },
          {
            title: "Interfaces",
            href: "/network/interfaces",
            icon: NetworkDevice,
            group: "Connectivity",
          },
          { title: "Routing", href: "/network/routing", icon: Route, group: "Connectivity" },
          {
            title: "Gateway",
            href: "/network/gateway",
            icon: ArrowLeftRight,
            group: "Connectivity",
          },
          {
            title: "Egress groups",
            href: "/network/egress",
            icon: Lifebuoy,
            group: "Connectivity",
          },
          { title: "Firewall", href: "/network/firewall", icon: FirewallCheck, group: "Security" },
          {
            title: "Protection",
            href: "/network/protection",
            icon: ShieldCheck,
            group: "Security",
          },
          { title: "VPN", href: "/network/vpn", icon: LockClosed, group: "Security" },
          { title: "DNS", href: "/network/dns", icon: Globe, group: "Addressing" },
          {
            title: "Address planning",
            href: "/network/ipam",
            icon: Hash,
            capability: "system.admin",
            group: "Addressing",
          },
          { title: "Traffic", href: "/network/traffic", icon: Traffic, group: "Activity" },
          {
            title: "Connections",
            href: "/network/connections",
            icon: Linked,
            group: "Activity",
          },
          {
            title: "Socket history",
            href: "/network/flows",
            icon: ClockRewind,
            capability: "system.admin",
            group: "Activity",
          },
          { title: "Drift", href: "/network/drift", icon: Monitoring, group: "Activity" },
          { title: "Tools", href: "/network/tools", icon: Wrench, group: "Diagnostics" },
          {
            title: "Packet captures",
            href: "/network/captures",
            icon: Crosshair,
            capability: "system.admin",
            group: "Diagnostics",
          },
          {
            title: "External checks",
            href: "/network/external",
            icon: Location,
            capability: "system.admin",
            group: "Diagnostics",
          },
          {
            title: "Saved runs",
            href: "/network/runs",
            icon: Notes,
            capability: "system.admin",
            group: "Diagnostics",
          },
        ],
      },
      {
        title: "Proxy & TLS",
        href: "/proxy",
        icon: Globe,
        children: [
          { title: "Overview", href: "/proxy", icon: GridSquare },
          { title: "Sites", href: "/proxy/sites", icon: Globe },
          { title: "Certificates", href: "/proxy/certificates", icon: LockClosed },
          { title: "TLS report", href: "/proxy/tls", icon: Inspect },
          { title: "Streams", href: "/proxy/streams", icon: ArrowLeftRight, needs: "nginx" },
          { title: "Ports", href: "/proxy/ports", icon: Router },
          { title: "Tunnel", href: "/proxy/tunnel", icon: CloudUpload },
          { title: "Traffic", href: "/proxy/traffic", icon: Traffic },
          { title: "Alerts", href: "/proxy/alerts", icon: Bell, capability: "system.admin" },
          { title: "Configuration", href: "/proxy/config", icon: FileText, needs: "nginx" },
        ],
      },
    ],
  },
  {
    label: "Management",
    items: [
      {
        title: "Server security",
        href: "/security",
        icon: Shield,
        children: [
          { title: "Overview", href: "/security", icon: GridSquare },
          { title: "SSH", href: "/security/ssh", icon: SecureConnection },
          { title: "Intrusion", href: "/security/intrusion", icon: ShieldOff },
          { title: "Logins", href: "/security/logins", icon: SignIn },
        ],
      },
      { title: "Backups", href: "/backups", icon: Archive },
      {
        title: "Host admin",
        icon: SettingsSliders,
        children: [
          { title: "Packages", href: "/packages", icon: Puzzle },
          { title: "System users", href: "/system-users", icon: Users, capability: "system.admin" },
          { title: "Audit log", href: "/audit", icon: Notes, capability: "system.admin" },
        ],
      },
      {
        title: "Dashboard settings",
        href: "/dashboard",
        icon: SettingsGear,
        children: [
          {
            title: "Version",
            href: "/dashboard",
            icon: CloudUpload,
            group: "Maintenance",
          },
          {
            title: "Operations",
            href: "/dashboard/operations",
            icon: Logs,
            group: "Maintenance",
          },
          {
            title: "Recovery",
            href: "/dashboard/recovery",
            icon: Lifebuoy,
            capability: "system.admin",
            group: "Maintenance",
          },
          { title: "Features", href: "/dashboard/features", icon: Puzzle, group: "Configuration" },
          {
            title: "Configuration",
            href: "/dashboard/configuration",
            icon: SettingsSliders,
            capability: "system.admin",
            group: "Configuration",
          },
          {
            title: "Server migration",
            href: "/dashboard/migration",
            icon: ArrowLeftRight,
            capability: "service.control",
            group: "Configuration",
          },
          {
            title: "Connect",
            href: "/dashboard/link",
            icon: Link,
            capability: "system.admin",
            group: "Connections",
          },
          {
            title: "Hub",
            href: "/dashboard/hub",
            icon: Hub,
            // Every linked account manages its own sign-in. The server withholds admin controls.
            capability: "read",
            hubLink: true,
            group: "Connections",
          },
        ],
      },
    ],
  },
]

/**
 * The account's own pages. They live in the footer menu and the palette rather
 * than in a nav group, because none of them is a place on the server — it is
 * the same identity menu on every page. Every entry is a leaf, the first one
 * being the section's root, so the menu, the palette and the breadcrumb each
 * point at exactly one page.
 */
export const PERSONAL_NAV: NavChild[] = [
  { title: "Profile", href: "/account", icon: UserSettings },
  { title: "Account security", href: "/account/security", icon: Shield },
  { title: "Sessions", href: "/account/sessions", icon: DesktopDevice },
  { title: "API keys", href: "/account/keys", icon: ApiKey },
  { title: "Workspace", href: "/account/workspace", icon: GridSquare },
  { title: "Dashboard users", href: "/account/users", icon: Users, capability: "system.admin" },
]

/**
 * The account as a section of the rail, for the one thing the footer menu
 * cannot do: say where you are once you are inside it. Opening any of its
 * pages drills the rail in exactly as Docker's row does, so the six pages are
 * a list you can walk rather than a menu you have to reopen.
 */
export const ACCOUNT_SECTION = {
  title: "Account",
  href: "/account",
  icon: UserSettings,
  children: PERSONAL_NAV,
} satisfies NavItem

/**
 * One deployment's pages, in the order a project is read: what it is, what has
 * shipped, what it is saying, what it is running on, and a way in. The href is
 * a suffix because the project is the prefix — `/deploy/12` plus this.
 *
 * `game` entries belong to a game server and nothing else; the rail learns the
 * profile only once the project's own read lands, so it draws the rest of the
 * list immediately and these two when they are earned. The `stack` entry is
 * the same for a project that is a smart stack, which the server says
 * (`GET /deploy/{id}/stack`); it stands with them at the end of the list, so
 * earning it moves no other row.
 */
export type ProjectNavEntry = {
  title: string
  /** Appended to `/deploy/<id>`. Empty is the project's own overview. */
  path: string
  icon: React.ComponentType<{ className?: string }>
  /** Only for a game server. */
  game?: boolean
  /** Only for a project the server says is a stack. */
  stack?: boolean
}

export const PROJECT_NAV: ProjectNavEntry[] = [
  { title: "Overview", path: "", icon: GridSquare },
  { title: "Assistant", path: "/assistant", icon: Sparkles },
  { title: "Deployments", path: "/deployments", icon: Layers },
  { title: "Logs", path: "/logs", icon: Logs },
  { title: "Runtime", path: "/runtime", icon: Servers },
  { title: "Console", path: "/console", icon: Terminal },
  { title: "Players", path: "/players", icon: Users, game: true },
  { title: "Server settings", path: "/game-settings", icon: SettingsSliders, game: true },
  { title: "Stack", path: "/stack", icon: Monorepo, stack: true },
]

/**
 * The settings destinations, in the order a project is configured: what it
 * is, how it builds, how it runs, what it is given, where it answers, what it
 * keeps, what it depends on, what happens without anybody pressing Deploy,
 * and the things that cannot be undone.
 */
export const PROJECT_SETTINGS_NAV: (ProjectNavEntry & { key: string })[] = [
  { key: "general", title: "General", path: "/settings/general", icon: SettingsGear },
  { key: "build", title: "Build", path: "/settings/build", icon: Box },
  { key: "runtime", title: "Runtime", path: "/settings/runtime", icon: Cpu },
  { key: "variables", title: "Variables", path: "/settings/variables", icon: Key },
  { key: "domains", title: "Domains", path: "/settings/domains", icon: Globe },
  { key: "storage", title: "Storage", path: "/settings/storage", icon: Archive },
  { key: "databases", title: "Databases & backups", path: "/settings/databases", icon: Database },
  { key: "automation", title: "Automation", path: "/settings/automation", icon: Rss },
  { key: "danger", title: "Danger zone", path: "/settings/danger", icon: Warning },
]

/** Whether a nav entry owns the given path. */
export function navMatches(href: string, pathname: string) {
  // /proxy/sites/new can identify a real site named "new".
  if (href === "/proxy/sites" && pathname === "/proxy/new") return true
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`)
}

/**
 * Whether the path is this entry's page or one inside it. A group has no path
 * of its own — Metrics, Processes and Logs share no prefix — so it owns
 * whatever its entries do.
 */
export function navOwns(entry: NavEntry, pathname: string): boolean {
  return entry.href === undefined
    ? entry.children.some((child) => navOwns(child, pathname))
    : navMatches(entry.href, pathname)
}

/**
 * Landing pages that are themselves the list whose items open under the
 * section's own address: a process at `/processes/<pid>`, a project at
 * `/deploy/<id>` and the new-project page, a database at `/databases/<id>`.
 */
export const LIST_LANDINGS = new Set(["/processes", "/deploy", "/databases"])

const pathOf = (href: string) => href.split("?")[0]

/**
 * Whether a row inside a section's panel is where the reader is: on its page,
 * or on a page opened from it (a container under Containers, a jail under
 * Intrusion, a statement under a database's Performance).
 *
 * A row owns the addresses under its own, with one exception that keeps a
 * parent and its child from both being lit. A row other rows of the panel
 * hang under is the section's landing page (Docker's Overview at `/docker`, a
 * database's Home at `/databases/<id>`, Metrics above its Alerts): everything
 * under it is another row's page, so it is current on its own address alone.
 * A landing page in `LIST_LANDINGS` also keeps the pages no other row owns,
 * which are the items it lists.
 *
 * `siblings` is every row of the panel, the row itself included. A row's href
 * may carry the reader's place in its query string (a database's panel keeps
 * the schema and the table there), which is not part of which page it is.
 */
export function navCurrent(href: string, siblings: readonly string[], pathname: string): boolean {
  // A run is opened from its project's Deployments, and is one of them.
  const run = /^(\/deploy\/\d+)\/runs\//.exec(pathname)
  const here = run ? `${run[1]}/deployments` : pathname
  const path = pathOf(href)
  if (path === here) return true
  if (!navMatches(path, here)) return false
  const paths = siblings.map(pathOf).filter((other) => other !== path)
  if (!paths.some((other) => other.startsWith(`${path}/`))) return true
  return LIST_LANDINGS.has(path) && !paths.some((other) => navMatches(other, here))
}

/**
 * The section an entry is the root of, if it is one an account can hide.
 * Only the section's own row counts: Docker's Images is a page *inside* a
 * section, drawn whenever Docker's panel is, and never hidden on its own.
 */
function hideableKey(href: string): SectionKey | null {
  const key = sectionOf(href)
  return key && href === `/${key}` ? key : null
}

/**
 * Whether the rail draws an entry for this role and an account keeping
 * `hidden` out of its sidebar.
 *
 * A hidden section is still drawn while you are inside it — a deployment's
 * domain links into the proxy, and once there the rail has to be able to say
 * where you are — and a group goes when nothing in it is left to draw, which
 * is why the role is asked here rather than beside the call: Server
 * configuration with Packages hidden is empty to an account that cannot see
 * System users or the audit log. A `hubLink` page follows the same rule with
 * `hubLinked` in place of the account's choice: drawn while this server is
 * linked to a hub, and while you are on it either way. A page that `needs`
 * nginx goes the same way once the server is known to have none: `nginx` is
 * false only then, so a status not read yet hides nothing.
 */
export function shownFor(
  entry: {
    href?: string
    capability?: Capability
    children?: NavEntry[]
    hubLink?: boolean
    needs?: "nginx"
  },
  hidden: ReadonlySet<string>,
  pathname: string,
  can: (capability: Capability) => boolean,
  hubLinked = false,
  nginx = true,
): boolean {
  if (entry.capability && !can(entry.capability)) return false
  if (entry.href === undefined) {
    return (entry.children ?? []).some((child) =>
      shownFor(child, hidden, pathname, can, hubLinked, nginx),
    )
  }
  if (entry.hubLink && !hubLinked && !navMatches(entry.href, pathname)) return false
  if (entry.needs === "nginx" && !nginx && !navMatches(entry.href, pathname)) return false
  const key = hideableKey(entry.href)
  return !key || !hidden.has(key) || navMatches(entry.href, pathname)
}

/**
 * The rail's sections an account can hide, under the rail's own group names
 * and in its order, with the entry that draws each — what the first-run
 * question and the account's Workspace page offer a switch for.
 */
export function hideableSections(
  can: (capability: Capability) => boolean,
): { label: string; sections: { key: SectionKey; entry: NavItem }[] }[] {
  const walk = (entries: NavEntry[]): { key: SectionKey; entry: NavItem }[] =>
    entries.flatMap((entry) => {
      if (entry.capability && !can(entry.capability)) return []
      if (entry.href === undefined) return walk(entry.children)
      const key = hideableKey(entry.href)
      return key ? [{ key, entry }] : []
    })
  return NAV.map((group) => ({ label: group.label, sections: walk(group.items) })).filter(
    (group) => group.sections.length > 0,
  )
}

/** The rail entry that is a section's root: its name and glyph wherever it is named. */
export function sectionEntry(key: SectionKey): NavItem | undefined {
  const find = (entries: NavEntry[]): NavItem | undefined => {
    for (const entry of entries) {
      if (entry.href === `/${key}`) return entry
      const inner = entry.href === undefined ? find(entry.children) : undefined
      if (inner) return inner
    }
    return undefined
  }
  return find(NAV.flatMap((group) => group.items))
}

function chainIn(entries: NavEntry[], pathname: string): NavEntry[] {
  for (const entry of entries) {
    if (entry.children && navOwns(entry, pathname)) {
      return [entry, ...chainIn(entry.children, pathname)]
    }
  }
  return []
}

/**
 * The sections whose panels the rail shows for this path, outermost first —
 * Docker alone for anything under `/docker`, Monitoring for
 * `/processes/pm2`, the account for anything under `/account`. Empty is a page
 * that stands on its own, and the rail stays on its top-level list.
 */
export function sectionsFor(pathname: string): NavEntry[] {
  for (const group of NAV) {
    const chain = chainIn(group.items, pathname)
    if (chain.length > 0) return chain
  }
  if (navMatches(ACCOUNT_SECTION.href, pathname)) return [ACCOUNT_SECTION]
  return []
}

function locate(
  entries: NavEntry[],
  pathname: string,
  nested: boolean,
): { parents: string[]; title: string } | null {
  for (const entry of entries) {
    // Inside a section a page is where you are or it is not; a section, a
    // group, or a row of the top-level list also owns the pages under it.
    const here = entry.children || !nested ? navOwns(entry, pathname) : entry.href === pathname
    if (!here) continue
    if (entry.children) {
      const inner = locate(
        entry.children.filter((child) => child.href !== entry.href),
        pathname,
        true,
      )
      if (inner) return { parents: [entry.title, ...inner.parents], title: inner.title }
    }
    return { parents: [], title: entry.title }
  }
  return null
}

/**
 * The group, the sections it sits inside, and the page, for anything that has
 * to name the current location. A child's exact path wins over the section's
 * prefix match, so `/docker/images` reads as "Images", not "Docker", and a
 * section's own landing page — which shares its href — reads as the section.
 */
export function navLocation(
  pathname: string,
): { group?: string; parents: string[]; title: string } | null {
  for (const group of NAV) {
    const found = locate(group.items, pathname, false)
    if (found) return { group: group.label, ...found }
  }
  const personal = PERSONAL_NAV.find((i) => i.href === pathname)
  if (personal) return { group: "Account", parents: [], title: personal.title }
  return null
}

export const APP_NAME = "Just Dashboard"

/** What the page on screen says its tab is about (`components/shell/tab-title.tsx`). */
export type TabName = {
  /** Most specific first: the item, then what it belongs to. */
  parts: readonly string[]
  /** Said on purpose with `useTabTitle`, not read off the page's heading. */
  explicit: boolean
}

/** How many rail rows carry each title: "Alerts" is Metrics' and the proxy's. */
const TITLE_COUNT = (() => {
  const count = new Map<string, number>()
  const walk = (entries: readonly (NavEntry | NavChild)[]) => {
    for (const entry of entries) {
      // A section's landing row shares its address and is the section.
      count.set(entry.title, (count.get(entry.title) ?? 0) + 1)
      if ("children" in entry && entry.children)
        walk(entry.children.filter((child) => child.href !== entry.href))
    }
  }
  walk(NAV.flatMap((group) => group.items))
  walk(PERSONAL_NAV.filter((row) => row.href !== ACCOUNT_SECTION.href))
  return count
})()

/** One project's page from its address: `/deploy/12/logs` is "Logs". */
function projectPage(pathname: string): string | undefined {
  const rest = /^\/deploy\/\d+(\/.*)?$/.exec(pathname)?.[1]
  if (!rest) return undefined
  return [...PROJECT_SETTINGS_NAV, ...PROJECT_NAV].find(
    (entry) => entry.path && (rest === entry.path || rest.startsWith(`${entry.path}/`)),
  )?.title
}

/**
 * Where the nav puts an address, innermost first, and whether the address is a
 * rail row's own. A row inside a section is named alone unless another row has
 * the same name, and then with its section: "Alerts · Proxy & TLS". An address
 * under a row (a container under Containers) is named for that row, since the
 * item's own name comes from the page.
 */
function tabPlace(pathname: string): { names: string[]; own: boolean } {
  const section = sectionsFor(pathname).at(-1)
  if (!section?.children) {
    const row = NAV.flatMap((group) => group.items).find(
      (entry) => entry.href !== undefined && navMatches(entry.href, pathname),
    )
    return { names: row ? [row.title] : [], own: row?.href === pathname }
  }
  if (section.href === pathname) {
    // The section's landing page: "Profile" for the account, else the section.
    return { names: [navLocation(pathname)?.title ?? section.title], own: true }
  }
  let row: NavEntry | NavChild | undefined
  for (const child of section.children) {
    if (child.href === undefined || child.href === section.href) continue
    if (!navMatches(child.href, pathname)) continue
    if (!row || child.href.length > (row.href?.length ?? 0)) row = child
  }
  if (!row) {
    const page = projectPage(pathname)
    return { names: page ? [page, section.title] : [section.title], own: false }
  }
  const shared = (TITLE_COUNT.get(row.title) ?? 0) > 1
  return { names: shared ? [row.title, section.title] : [row.title], own: row.href === pathname }
}

/** What the nav calls this address: the row it is, or the one it is under. */
export function pageTitle(pathname: string): string | undefined {
  return tabPlace(pathname).names[0]
}

/**
 * What the browser's tab says on a page: "Files · Just Dashboard". An address
 * the nav has no row for takes the row or the section it sits under, and one
 * under no section takes the product's name alone.
 *
 * The item comes first. Every page of every database read "Databases" and
 * every page of every project "Deployments", so four tabs and the Back menu's
 * entries could not be told apart. `name` is what the page on screen says it
 * is about (`components/shell/tab-title.tsx`): "orders · Query · Databases", "shop ·
 * Logs · Deployments", "nginx · Containers", "Page not found". A page's
 * heading names it only where the nav has no row for the address, so a list
 * page keeps its rail entry's word; what a page says with `useTabTitle` is
 * always used. Two rows that share a word ("Alerts", "Traffic", "Configuration") carry their section. A word said twice is said once.
 *
 * A server linked to a Just Hub is one of several, and five tabs that all say
 * "Docker · Just Dashboard" cannot be told apart — so `host`, this server's
 * own host name, goes after the page: "Docker · atlas · Just Dashboard". It is
 * never the name the hub lists the server under, which is the hub's text and
 * the title has no room to say whose (hub-link-protocol §8.10). After the page
 * rather than before, so the page still leads and a narrow tab cuts the
 * product's name first. Unlinked, the title is exactly what it was.
 */
export function tabTitle(pathname: string, host?: string, name?: TabName): string {
  const { names, own } = tabPlace(pathname)
  const said = name && (name.explicit || !own) ? name.parts : []
  const seen = new Set<string>()
  const page = [...said, ...names]
    .map((part) => part.trim())
    .filter((part) => {
      const key = part.toLowerCase()
      if (!part || seen.has(key)) return false
      seen.add(key)
      return true
    })
  return [...page, host?.trim() || undefined, APP_NAME].filter(Boolean).join(" · ")
}
