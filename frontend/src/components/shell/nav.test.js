import { expect, test } from "bun:test"
import { NAV, groupedChildren, navCurrent, navLocation, shownFor, tabTitle } from "./nav"

test("a page in the nav names the tab", () => {
  expect(tabTitle("/files")).toBe("Files · Just Dashboard")
  expect(tabTitle("/")).toBe("Overview · Just Dashboard")
  expect(tabTitle("/docker/images")).toBe("Images · Just Dashboard")
  expect(tabTitle("/account")).toBe("Profile · Just Dashboard")
  expect(tabTitle("/account/sessions")).toBe("Sessions · Just Dashboard")
})

test("the Virtual machines link follows Docker and stays visible on a guest's page", () => {
  const apps = NAV.find((group) => group.label === "Apps & code").items
  const entry = apps[apps.findIndex((item) => item.href === "/docker") + 1]
  expect(entry.href).toBe("/vms")
  const reader = (capability) => capability === "read"
  const hidden = new Set(["vms"])
  expect(shownFor(entry, new Set(), "/", reader)).toBe(true)
  expect(shownFor(entry, hidden, "/", reader)).toBe(false)
  expect(shownFor(entry, hidden, "/vms/libvirt/demo", reader)).toBe(true)
  expect(shownFor(entry, hidden, "/vms/libvirt/demo", () => false)).toBe(false)
  expect(tabTitle("/vms/libvirt/demo")).toBe("Virtual machines · Just Dashboard")
})

test("two rows that share a word carry their section", () => {
  const pairs = [
    ["/metrics/alerts", "Alerts · Monitoring", "/proxy/alerts", "Alerts · Proxy & TLS"],
    ["/proxy/traffic", "Traffic · Proxy & TLS", "/network/traffic", "Traffic · Network"],
    ["/map", "Server map", "/databases/map", "Database map"],
    ["/security", "Server security", "/account/security", "Account security"],
    [
      "/dashboard/configuration",
      "Configuration · Dashboard settings",
      "/proxy/config",
      "Configuration · Proxy & TLS",
    ],
  ]
  for (const [a, titleA, b, titleB] of pairs) {
    expect(tabTitle(a)).toBe(`${titleA} · Just Dashboard`)
    expect(tabTitle(b)).toBe(`${titleB} · Just Dashboard`)
  }
})

test("no two rows of the rail give their tabs the same title", () => {
  const seen = new Map()
  const walk = (entries) => {
    for (const entry of entries) {
      if (entry.href !== undefined) {
        const title = tabTitle(entry.href)
        // A section's landing row has the section's address, and its title.
        if (seen.has(title) && seen.get(title) !== entry.href)
          throw new Error(`${entry.href} and ${seen.get(title)} are both "${title}"`)
        seen.set(title, entry.href)
      }
      if (entry.children) walk(entry.children)
    }
  }
  walk(NAV.flatMap((group) => group.items))
  expect(seen.size).toBeGreaterThan(60)
})

test("an address under a row takes that row, or the section it sits in", () => {
  expect(tabTitle("/docker/containers/3f2a9c")).toBe("Containers · Just Dashboard")
  expect(tabTitle("/deploy/7")).toBe("Deployments · Just Dashboard")
  expect(tabTitle("/deploy/7/logs")).toBe("Logs · Deployments · Just Dashboard")
  expect(tabTitle("/account/no-such-page")).toBe("Account · Just Dashboard")
})

test("the item a page is about leads the title", () => {
  const heading = (...parts) => ({ parts, explicit: false })
  const said = (...parts) => ({ parts, explicit: true })
  const title = (path, name) => tabTitle(path, undefined, name)
  expect(title("/docker/containers/3f2a9c", heading("nginx"))).toBe(
    "nginx · Containers · Just Dashboard",
  )
  expect(title("/databases/1/query", heading("orders · Query"))).toBe(
    "orders · Query · Databases · Just Dashboard",
  )
  expect(title("/deploy/7", heading("shop"))).toBe("shop · Deployments · Just Dashboard")
  expect(title("/deploy/7/logs", heading("shop"))).toBe(
    "shop · Logs · Deployments · Just Dashboard",
  )
  expect(title("/deploy/7/settings/domains", heading("shop"))).toBe(
    "shop · Domains · Deployments · Just Dashboard",
  )
  expect(title("/deploy/7/runs/84", said("Deployment #42", "shop"))).toBe(
    "Deployment #42 · shop · Deployments · Just Dashboard",
  )
  expect(title("/deploy/new", heading("New project"))).toBe(
    "New project · Deployments · Just Dashboard",
  )
  expect(title("/no-such-page", heading("Page not found"))).toBe("Page not found · Just Dashboard")
  expect(title("/docker/no-such-page", heading("Page not found"))).toBe(
    "Page not found · Docker · Just Dashboard",
  )
  // The server's name still follows the page.
  expect(tabTitle("/docker/containers/3f2a9c", "atlas", heading("nginx"))).toBe(
    "nginx · Containers · atlas · Just Dashboard",
  )
})

test("a list page keeps its rail entry's word unless the page says otherwise on purpose", () => {
  const title = (path, name) => tabTitle(path, undefined, name)
  expect(title("/docker/images", { parts: ["Container images"], explicit: false })).toBe(
    "Images · Just Dashboard",
  )
  expect(title("/docker/images", { parts: ["nginx:1.27"], explicit: true })).toBe(
    "nginx:1.27 · Images · Just Dashboard",
  )
  // A word said twice is said once, whatever its case.
  expect(title("/deploy/7/deployments", { parts: ["shop"], explicit: false })).toBe(
    "shop · Deployments · Just Dashboard",
  )
  expect(title("/databases/9", { parts: ["databases"], explicit: false })).toBe(
    "databases · Just Dashboard",
  )
  expect(title("/files", { parts: [], explicit: false })).toBe("Files · Just Dashboard")
})

test("an address under no section falls back to the product's name", () => {
  expect(tabTitle("/no-such-page")).toBe("Just Dashboard")
})

test("a server linked to a hub names itself after the page", () => {
  expect(tabTitle("/docker", "atlas")).toBe("Docker · atlas · Just Dashboard")
  expect(tabTitle("/no-such-page", "atlas")).toBe("atlas · Just Dashboard")
  // Unlinked, or before the hub has named it, the title is what it always was.
  expect(tabTitle("/docker", undefined)).toBe("Docker · Just Dashboard")
  expect(tabTitle("/docker", "  ")).toBe("Docker · Just Dashboard")
})

test("Settings → Hub is in the rail only on a linked server, or while you are on it", () => {
  const settings = NAV.flatMap((group) => group.items).find((entry) => entry.href === "/dashboard")
  const hub = settings.children.find((child) => child.href === "/dashboard/hub")
  const admin = () => true
  const none = new Set()
  expect(hub.hubLink).toBe(true)
  expect(shownFor(hub, none, "/dashboard", admin)).toBe(false)
  expect(shownFor(hub, none, "/dashboard", admin, true)).toBe(true)
  expect(shownFor(hub, none, "/dashboard/hub", admin)).toBe(true)
  const reader = (capability) => capability === "read"
  expect(shownFor(hub, none, "/dashboard", reader, true)).toBe(true)
  expect(shownFor(hub, none, "/dashboard", reader, false)).toBe(false)
  // The site connection beside it is still an administrator's.
  const connect = settings.children.find((child) => child.href === "/dashboard/link")
  expect(shownFor(connect, none, "/dashboard", admin)).toBe(true)
  expect(shownFor(connect, none, "/dashboard", reader, true)).toBe(false)
  expect(shownFor(hub, none, "/dashboard", () => false, true)).toBe(false)
  expect(navLocation("/dashboard/hub")?.title).toBe("Hub")
  expect(tabTitle("/dashboard/hub")).toBe("Hub · Just Dashboard")
})

test("the Network rail is the overview and five headed groups, not eighteen siblings", () => {
  const network = NAV.flatMap((group) => group.items).find((entry) => entry.href === "/network")
  const groups = groupedChildren(network.children)
  expect(groups.map((group) => group.label)).toEqual([
    undefined,
    "Connectivity",
    "Security",
    "Addressing",
    "Activity",
    "Diagnostics",
  ])
  expect(groups[0].items.map((item) => item.title)).toEqual(["Overview"])
  expect(groups.map((group) => group.items.length)).toEqual([1, 4, 3, 2, 4, 4])
  // Nothing was dropped or moved out of the section by the grouping.
  expect(network.children).toHaveLength(18)
  expect(groups.find((group) => group.label === "Activity").items.map((i) => i.title)).toEqual([
    "Traffic",
    "Connections",
    "Socket history",
    "Drift",
  ])
})

test("a section that names no heading is the one list it always was", () => {
  const docker = NAV.flatMap((group) => group.items).find((entry) => entry.href === "/docker")
  expect(groupedChildren(docker.children)).toEqual([{ label: undefined, items: docker.children }])
  expect(groupedChildren([])).toEqual([])
})

test("no two pages of one section share a glyph", () => {
  const sections = NAV.flatMap((group) => group.items).flatMap((entry) =>
    entry.href === undefined ? [entry, ...entry.children] : [entry],
  )
  for (const section of sections) {
    const glyphs = (section.children ?? []).map((child) => child.icon)
    const shared = (section.children ?? [])
      .filter((child, index) => glyphs.indexOf(child.icon) !== index)
      .map((child) => child.title)
    expect({ section: section.title, shared }).toEqual({ section: section.title, shared: [] })
  }
})

/** Every row of a section's panel, as the rail hands them to `navCurrent`. */
function panelOf(href) {
  const find = (entries) => {
    for (const entry of entries) {
      if (href === "/processes" && entry.title === "Monitoring") return entry
      if (entry.href === href && entry.children) return entry
      const inner = entry.children ? find(entry.children) : undefined
      if (inner) return inner
    }
    return undefined
  }
  return find(NAV.flatMap((group) => group.items)).children
}

/** The titles the panel lights for an address: one, or none. */
function lit(panel, pathname) {
  const hrefs = panel.flatMap((row) => (row.href === undefined ? [] : [row.href]))
  return panel
    .filter((row) => row.href !== undefined && navCurrent(row.href, hrefs, pathname))
    .map((row) => row.title)
}

test("an item's page lights the row it was opened from", () => {
  const cases = [
    ["/docker", "/docker/containers/4f2a", "Containers"],
    ["/docker", "/docker/stacks/shop", "Stacks"],
    ["/docker", "/docker/images/sha256:abc", "Images"],
    ["/docker", "/docker/volumes/pgdata", "Volumes"],
    ["/docker", "/docker/networks/bridge", "Networks"],
    ["/processes", "/processes/pm2/api", "PM2"],
    ["/processes", "/processes/services/nginx.service", "Services"],
    ["/security", "/security/intrusion/jails/sshd", "Intrusion"],
    ["/network", "/network/dns/services/unbound", "DNS"],
    ["/network", "/network/traffic/containers/web", "Traffic"],
    ["/network", "/network/vpn/wg0", "VPN"],
    ["/network", "/network/connections/203.0.113.9", "Connections"],
    ["/proxy", "/proxy/sites/example.com", "Sites"],
    ["/proxy", "/proxy/new", "Sites"],
    ["/proxy", "/proxy/ports/443", "Ports"],
  ]
  for (const [section, pathname, title] of cases) {
    expect([pathname, lit(panelOf(section), pathname)]).toEqual([pathname, [title]])
  }
})

test("a section's landing page is not lit on the pages of its other rows", () => {
  expect(lit(panelOf("/docker"), "/docker")).toEqual(["Overview"])
  expect(lit(panelOf("/docker"), "/docker/images")).toEqual(["Images"])
  expect(lit(panelOf("/network"), "/network/firewall")).toEqual(["Firewall"])
  expect(lit(panelOf("/dashboard"), "/dashboard/configuration")).toEqual(["Configuration"])
  // An address under the section that no row owns lights nothing: the
  // overview is not where a page that does not exist was opened from.
  expect(lit(panelOf("/docker"), "/docker/nothing-here")).toEqual([])
})

test("a landing page that is the list keeps the items it lists", () => {
  expect(lit(panelOf("/processes"), "/processes")).toEqual(["Processes"])
  expect(lit(panelOf("/processes"), "/processes/4242")).toEqual(["Processes"])
  expect(lit(panelOf("/processes"), "/processes/pm2")).toEqual(["PM2"])
  expect(lit(panelOf("/deploy"), "/deploy/new")).toEqual(["Projects"])
  expect(lit(panelOf("/deploy"), "/deploy/12/logs")).toEqual(["Projects"])
  expect(lit(panelOf("/deploy"), "/deploy/templates")).toEqual(["Templates"])
  expect(lit(panelOf("/databases"), "/databases/3/query")).toEqual(["Databases"])
  expect(lit(panelOf("/databases"), "/databases/map")).toEqual(["Database map"])
})

test("a group's panel lights the page an item hangs under", () => {
  const administration = NAV.flatMap((group) => group.items).find(
    (entry) => entry.title === "Host admin",
  ).children
  expect(lit(administration, "/packages/nginx")).toEqual(["Packages"])
  expect(lit(administration, "/system-users/groups/wheel")).toEqual(["System users"])
  expect(lit(administration, "/system-users/user/deploy")).toEqual(["System users"])
  const monitoring = NAV.flatMap((group) => group.items).find(
    (entry) => entry.title === "Monitoring",
  ).children
  expect(lit(monitoring, "/metrics/alerts")).toEqual(["Alerts"])
  expect(lit(monitoring, "/metrics")).toEqual(["Metrics"])
})

test("a database's and a project's own panels light one row", () => {
  const database = [
    { title: "Home", href: "/databases/3" },
    { title: "Data", href: "/databases/3/data?schema=public&table=orders" },
    { title: "Access", href: "/databases/3/access" },
    { title: "Performance", href: "/databases/3/performance" },
    { title: "General", href: "/databases/3/settings" },
    { title: "Network", href: "/databases/3/settings/network" },
  ]
  expect(lit(database, "/databases/3")).toEqual(["Home"])
  expect(lit(database, "/databases/3/data")).toEqual(["Data"])
  expect(lit(database, "/databases/3/access/app")).toEqual(["Access"])
  expect(lit(database, "/databases/3/performance/statements/9f~2a")).toEqual(["Performance"])
  expect(lit(database, "/databases/3/settings")).toEqual(["General"])
  expect(lit(database, "/databases/3/settings/network")).toEqual(["Network"])

  const project = [
    { title: "Overview", href: "/deploy/12" },
    { title: "Deployments", href: "/deploy/12/deployments" },
    { title: "Logs", href: "/deploy/12/logs" },
  ]
  // A run is one of the project's Deployments, though its address is not under them.
  expect(lit(project, "/deploy/12/runs/88")).toEqual(["Deployments"])
  expect(lit(project, "/deploy/12")).toEqual(["Overview"])
  expect(lit(project, "/deploy/12/logs")).toEqual(["Logs"])
})

test("Streams and Configuration leave the rail on a server known to have no nginx", () => {
  const proxy = NAV.flatMap((group) => group.items).find((entry) => entry.href === "/proxy")
  const page = (href) => proxy.children.find((child) => child.href === href)
  const admin = () => true
  const none = new Set()
  const needing = proxy.children.filter((child) => child.needs === "nginx").map((c) => c.href)
  expect(needing).toEqual(["/proxy/streams", "/proxy/config"])
  for (const href of needing) {
    // Not read yet is not absent: the default draws the row.
    expect(shownFor(page(href), none, "/proxy", admin)).toBe(true)
    expect(shownFor(page(href), none, "/proxy", admin, false, true)).toBe(true)
    expect(shownFor(page(href), none, "/proxy", admin, false, false)).toBe(false)
    // Opened by its address, the rail still says where you are.
    expect(shownFor(page(href), none, href, admin, false, false)).toBe(true)
  }
  expect(
    shownFor(page("/proxy/streams"), none, "/proxy/streams/bastion", admin, false, false),
  ).toBe(true)
  // Every other page of the section reads something a Caddy server has.
  expect(shownFor(page("/proxy/sites"), none, "/proxy", admin, false, false)).toBe(true)
  expect(shownFor(proxy, none, "/dashboard", admin, false, false)).toBe(true)
})
