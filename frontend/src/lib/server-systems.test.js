import { describe, expect, test } from "bun:test"
import {
  FACE_SIZE,
  FRAME,
  SECTION_MIN,
  SYSTEM_LOOK,
  clearDrop,
  containerRole,
  detectSystems,
  frameBox,
  layoutAtlas,
  lookOf,
  neighbours,
  settle,
  systemCensus,
  systemTitle,
} from "./server-systems"
import { overlaps } from "./map-room"
import { DEFAULT_DOCUMENT, decodeDocument, isArranged, withLook, withoutSizes } from "./server-map"

const item = (id, name, extra = {}) => ({
  id,
  name,
  tone: "ok",
  state: "running",
  href: `/x/${encodeURIComponent(id)}`,
  ...extra,
})

const reading = (key, items, extra = {}) => ({
  key,
  total: items.length,
  items,
  state: "read",
  ...extra,
})
const link = (from, to, via, also) => ({ from, to, via, ...(also ? { also } : {}) })

function serverMap(kinds, links = []) {
  return { host: { hostname: "box" }, kinds, links, checkedAt: "2026-10-29T00:00:00Z" }
}

/**
 * A deployment the way the server reports one: its release in a stack of two
 * containers, a bound Postgres in its own container with a volume and a nightly
 * dump, a domain with its certificate and the checkout it is built from.
 */
function shop() {
  return serverMap(
    [
      reading("projects", [item("project:1", "shop", { product: "nextjs" })]),
      reading("stacks", [item("stack:jd-shop", "jd-shop")]),
      reading("containers", [
        item("container:web", "shop-web-1", { product: "nodejs" }),
        item("container:worker", "shop-worker-1", { product: "nodejs" }),
        item("container:pg", "shop-postgres", { product: "postgres" }),
      ]),
      reading("databases", [item("db:1", "shop-db", { product: "postgres" })]),
      reading("volumes", [item("volume:pg", "shop-pg-data")]),
      reading("domains", [item("domain:shop.example.com", "shop.example.com")]),
      reading("certificates", [item("cert:/le/shop", "shop.example.com")]),
      reading("repositories", [item("repo:/srv/shop", "shop", { product: "git" })]),
      reading("backups", [item("backup:1", "shop nightly")]),
      reading("images", [item("image:sha", "node:22")]),
      reading("keys", [item("key:1", "ci")]),
    ],
    [
      link("project:1", "container:web", "release"),
      link("project:1", "container:worker", "release"),
      link("project:1", "stack:jd-shop", "release"),
      link("stack:jd-shop", "container:web", "member"),
      link("stack:jd-shop", "container:worker", "member"),
      link("project:1", "db:1", "binding", ["reference"]),
      link("container:pg", "db:1", "serves"),
      link("container:pg", "volume:pg", "mount"),
      link("db:1", "backup:1", "backup"),
      link("domain:shop.example.com", "project:1", "route"),
      link("domain:shop.example.com", "cert:/le/shop", "certificate"),
      link("project:1", "repo:/srv/shop", "source"),
      link("container:web", "image:sha", "image"),
    ],
  )
}

describe("containerRole", () => {
  test("an image that says what it is decides", () => {
    expect(containerRole({ name: "main", product: "postgres" })).toBe("database")
    expect(containerRole({ name: "x", product: "redis" })).toBe("cache")
    expect(containerRole({ name: "edge", product: "caddy" })).toBe("proxy")
    expect(containerRole({ name: "site", product: "nextjs" })).toBe("web")
  })

  test("a language's image is read by its name", () => {
    expect(containerRole({ name: "shop-worker-1", product: "nodejs" })).toBe("worker")
    expect(containerRole({ name: "just-dashboard-backend-1", product: "docker" })).toBe("api")
    expect(containerRole({ name: "just-dashboard-frontend-1", product: "docker" })).toBe("web")
    expect(containerRole({ name: "blog-1", product: "nginx" })).toBe("web")
    expect(containerRole({ name: "thing", product: "python" })).toBe("app")
  })
})

describe("detectSystems", () => {
  test("a deployment takes what it runs, keeps and answers to", () => {
    const [system, ...rest] = detectSystems(shop())
    expect(rest).toHaveLength(0)
    expect(system.kind).toBe("project")
    expect(systemTitle(system)).toBe("shop")
    const items = new Set(system.nodes.map((n) => n.itemId))
    for (const id of [
      "project:1",
      "container:web",
      "container:worker",
      "container:pg",
      "db:1",
      "volume:pg",
      "backup:1",
      "domain:shop.example.com",
      "cert:/le/shop",
      "repo:/srv/shop",
      "logs:project:1",
    ]) {
      expect(items.has(id)).toBe(true)
    }
    // What the map leaves to its own pages is not drawn.
    expect(items.has("image:sha")).toBe(false)
    expect(items.has("key:1")).toBe(false)
  })

  test("a release that runs as a stack is framed, with one line to the frame", () => {
    const [system] = detectSystems(shop())
    expect(system.frames.map((f) => f.itemId)).toEqual(["stack:jd-shop"])
    const web = system.nodes.find((n) => n.itemId === "container:web")
    expect(web.frame).toBe("stack:jd-shop")
    const fromProject = system.edges.filter(
      (e) => e.source.endsWith("/project:1") && e.shape === "flow",
    )
    expect(fromProject.map((e) => e.target.split("/").pop()).sort()).toEqual([
      "db:1",
      "frame:stack:jd-shop",
    ])
    // The stack's members are held by its frame, not wired to it.
    expect(system.edges.some((e) => e.via === "member")).toBe(false)
  })

  test("the checkout, the logs and the certificate hang under their boxes", () => {
    const [system] = detectSystems(shop())
    const project = system.nodes.find((n) => n.itemId === "project:1")
    const domain = system.nodes.find((n) => n.itemId === "domain:shop.example.com")
    const repo = system.nodes.find((n) => n.itemId === "repo:/srv/shop")
    const logs = system.nodes.find((n) => n.itemId === "logs:project:1")
    const cert = system.nodes.find((n) => n.itemId === "cert:/le/shop")
    expect(repo.face).toBe("satellite")
    expect(repo.host).toBe(project.id)
    expect(repo.port).toBe("Source")
    expect(logs.host).toBe(project.id)
    expect(logs.item.href).toBe(`${project.item.href}/logs`)
    expect(cert.host).toBe(domain.id)
    for (const sat of [repo, logs]) {
      expect(sat.y).toBeGreaterThanOrEqual(project.y + project.height)
    }
    const sub = system.edges.filter((e) => e.shape === "sub")
    expect(sub).toHaveLength(3)
  })

  test("lines run left to right: the domain, the deployment, its containers, its data, the backup", () => {
    const [system] = detectSystems(shop())
    const x = (id) => system.nodes.find((n) => n.itemId === id).x
    expect(x("domain:shop.example.com")).toBeLessThan(x("project:1"))
    expect(x("project:1")).toBeLessThan(x("container:web"))
    expect(x("container:pg")).toBeLessThan(x("db:1"))
    expect(x("db:1")).toBeLessThan(x("backup:1"))
    const at = new Map(system.nodes.map((n) => [n.id, n]))
    for (const f of system.frames) at.set(f.id, f)
    for (const e of system.edges.filter((e) => e.shape === "flow")) {
      expect(at.get(e.source).x).toBeLessThan(at.get(e.target).x)
    }
  })

  test("no two boxes in a system overlap, and the frame holds every one", () => {
    const [system] = detectSystems(shop())
    const boxes = system.nodes.filter((n) => !n.frame)
    for (const a of boxes) {
      for (const b of boxes) {
        if (a === b) continue
        const apart =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y
        expect(apart).toBe(true)
      }
      expect(a.x).toBeGreaterThanOrEqual(0)
      expect(a.y).toBeGreaterThanOrEqual(0)
      expect(a.x + a.width).toBeLessThanOrEqual(system.width)
      expect(a.y + a.height).toBeLessThanOrEqual(system.height)
    }
    const frame = system.frames[0]
    for (const n of system.nodes.filter((n) => n.frame)) {
      expect(n.x).toBeGreaterThanOrEqual(frame.x)
      expect(n.y).toBeGreaterThan(frame.y)
      expect(n.x + n.width).toBeLessThanOrEqual(frame.x + frame.width)
      expect(n.y + n.height).toBeLessThanOrEqual(frame.y + frame.height)
    }
  })

  test("the same reading lays out the same diagram", () => {
    expect(JSON.stringify(detectSystems(shop()))).toBe(JSON.stringify(detectSystems(shop())))
  })

  test("what two systems both use is drawn in each and marked shared", () => {
    const map = serverMap(
      [
        reading("projects", [item("project:1", "api"), item("project:2", "n8n")]),
        reading("containers", [item("container:pg", "postgres-main", { product: "postgres" })]),
        reading("databases", [item("db:9", "main-pg", { product: "postgres" })]),
      ],
      [
        link("project:1", "db:9", "binding"),
        link("project:2", "db:9", "reference"),
        link("container:pg", "db:9", "serves"),
      ],
    )
    const systems = detectSystems(map)
    expect(systems.map((s) => s.kind)).toEqual(["project", "project"])
    for (const s of systems) {
      const db = s.nodes.find((n) => n.itemId === "db:9")
      expect(db.shared).toEqual(systems.filter((o) => o !== s).map((o) => o.id))
      expect(s.nodes.some((n) => n.itemId === "container:pg")).toBe(true)
    }
  })

  test("a stack in nobody's release is its own system, its card wired to its members", () => {
    const map = serverMap(
      [
        reading("stacks", [item("stack:monitoring", "monitoring")]),
        reading("containers", [
          item("container:g", "grafana", { product: "grafana" }),
          item("container:p", "prometheus", { product: "prometheus" }),
        ]),
        reading("volumes", [item("volume:g", "grafana-storage")]),
        reading("domains", [item("domain:metrics.example.com", "metrics.example.com")]),
      ],
      [
        link("stack:monitoring", "container:g", "member"),
        link("stack:monitoring", "container:p", "member"),
        link("stack:monitoring", "volume:g", "member"),
        link("container:g", "volume:g", "mount"),
        link("domain:metrics.example.com", "container:g", "route"),
      ],
    )
    const [system] = detectSystems(map)
    expect(system.kind).toBe("stack")
    expect(system.frames).toHaveLength(0)
    const card = system.nodes.find((n) => n.itemId === "stack:monitoring")
    expect(card.face).toBe("stack")
    expect(system.edges.filter((e) => e.via === "member")).toHaveLength(2)
    // The volume a member mounts is joined by the mount, not again by the stack.
    expect(system.edges.some((e) => e.via === "member" && e.target.endsWith("volume:g"))).toBe(
      false,
    )
    expect(system.nodes.find((n) => n.itemId === "container:g").role).toBe("monitoring")
  })

  test("this dashboard is a system: its address, its tailnet, its stack and its store", () => {
    const map = serverMap(
      [
        reading("dashboard", [
          item("dashboard:self", "Just Dashboard", { product: "just-dashboard" }),
          item("dashboard:site", "box.tail.ts.net:8443"),
          item("dashboard:store", "vpsd.db", { product: "sqlite" }),
        ]),
        reading("stacks", [item("stack:just-dashboard", "just-dashboard")]),
        reading("containers", [
          item("container:caddy", "just-dashboard-caddy-1", { product: "caddy" }),
          item("container:fe", "just-dashboard-frontend-1"),
          item("container:be", "just-dashboard-backend-1"),
        ]),
        reading("tunnels", [item("vpn:tailscale", "Tailscale", { product: "tailscale" })]),
      ],
      [
        link("dashboard:self", "stack:just-dashboard", "self"),
        link("stack:just-dashboard", "container:caddy", "member"),
        link("stack:just-dashboard", "container:fe", "member"),
        link("stack:just-dashboard", "container:be", "member"),
        link("dashboard:site", "dashboard:self", "route"),
        link("dashboard:site", "vpn:tailscale", "tailnet"),
        link("container:be", "dashboard:store", "mount"),
      ],
    )
    const systems = detectSystems(map)
    expect(systems).toHaveLength(1)
    const [system] = systems
    expect(system.kind).toBe("dashboard")
    const face = (id) => system.nodes.find((n) => n.itemId === id)
    expect(face("dashboard:site").face).toBe("entry")
    expect(face("dashboard:store").face).toBe("datastore")
    expect(face("vpn:tailscale").face).toBe("entry")
    expect(face("container:caddy").role).toBe("proxy")
    expect(face("container:fe").role).toBe("web")
    expect(face("container:be").role).toBe("api")
    // The tailnet stands before the address it carries.
    expect(face("vpn:tailscale").x).toBeLessThan(face("dashboard:site").x)
    expect(system.frames.map((f) => f.itemId)).toEqual(["stack:just-dashboard"])
    expect(systemCensus(system)).toMatchObject({ containers: 3, databases: 1, domains: 1 })
  })

  test("a service is drawn only when something is wired to it", () => {
    const map = serverMap(
      [
        reading("services", [
          item("unit:gitea.service", "gitea"),
          item("unit:cron.service", "cron"),
          item("unit:postgresql.service", "postgresql"),
        ]),
        reading("domains", [item("domain:git.example.com", "git.example.com")]),
        reading("databases", [item("db:4", "legacy", { product: "postgres" })]),
      ],
      [
        link("domain:git.example.com", "unit:gitea.service", "route"),
        link("unit:postgresql.service", "db:4", "serves"),
      ],
    )
    const systems = detectSystems(map)
    // A native database is named by itself, and takes the service it runs under.
    expect(systems.map((s) => [s.kind, systemTitle(s)])).toEqual([
      ["database", "legacy"],
      ["service", "gitea"],
    ])
    expect(systems[0].nodes.some((n) => n.itemId === "unit:postgresql.service")).toBe(true)
    expect(systems.flatMap((s) => s.nodes).some((n) => n.itemId === "unit:cron.service")).toBe(
      false,
    )
  })

  test("what nothing claims is one system of its own, last", () => {
    const map = serverMap(
      [
        reading("projects", [item("project:1", "api")]),
        reading("domains", [item("domain:old.example.com", "old.example.com", { tone: "danger" })]),
        reading("certificates", [item("cert:/le/old", "old.example.com")]),
        reading("volumes", [item("volume:old", "old-uploads", { tone: "idle" })]),
        reading("backups", [item("backup:etc", "etc configs")]),
      ],
      [link("domain:old.example.com", "cert:/le/old", "certificate")],
    )
    const systems = detectSystems(map)
    expect(systems.map((s) => s.kind)).toEqual(["project", "loose"])
    const loose = systems[1]
    expect(systemTitle(loose)).toBe("Everything else")
    expect(loose.nodes.map((n) => n.itemId).sort()).toEqual([
      "backup:etc",
      "cert:/le/old",
      "domain:old.example.com",
      "volume:old",
    ])
    expect(loose.nodes.find((n) => n.itemId === "cert:/le/old").face).toBe("satellite")
    expect(loose.nodes.some((n) => n.itemId.startsWith("logs:"))).toBe(false)
  })

  test("what nothing claims stands in rows, one kind after another, however much of it there is", () => {
    const names = Array.from({ length: 30 }, (_, i) => `checkout-${String(i).padStart(2, "0")}`)
    const map = serverMap(
      [
        reading("domains", [
          item("domain:old.example.com", "old.example.com"),
          item("domain:older.example.com", "older.example.com"),
        ]),
        reading("certificates", [item("cert:/le/old", "old.example.com")]),
        reading(
          "repositories",
          names.map((name) => item(`repo:/srv/${name}`, name)),
        ),
        reading("volumes", [item("volume:uploads", "uploads")]),
        reading("backups", [
          item("backup:uploads", "uploads nightly"),
          item("backup:etc", "etc configs"),
        ]),
      ],
      [
        link("domain:old.example.com", "cert:/le/old", "certificate"),
        link("volume:uploads", "backup:uploads", "backup"),
      ],
    )
    const [loose] = detectSystems(map)
    expect(loose.kind).toBe("loose")
    const at = (itemId) => loose.nodes.find((n) => n.itemId === itemId)

    // Thirty checkouts in the one column their kind has were a tower.
    expect(loose.width).toBeGreaterThan(loose.height)
    const repos = loose.nodes.filter((n) => n.kind === "repositories")
    const rows = [...new Set(repos.map((n) => n.y))].sort((a, b) => a - b)
    expect(rows.length).toBeGreaterThan(1)
    expect(rows.length).toBeLessThan(10)
    // Read along each row and then down: the order the rail would list them in.
    const read = [...repos].sort((a, b) => a.y - b.y || a.x - b.x).map((n) => n.item.name)
    expect(read).toEqual(names)

    for (const a of loose.nodes) {
      for (const b of loose.nodes) {
        if (a === b) continue
        const apart =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y
        expect(apart).toBe(true)
      }
      expect(a.x).toBeGreaterThanOrEqual(0)
      expect(a.y).toBeGreaterThanOrEqual(0)
      expect(a.x + a.width).toBeLessThanOrEqual(loose.width)
      expect(a.y + a.height).toBeLessThanOrEqual(loose.height)
    }

    // One kind after another: the domains above the checkouts, the backups under them.
    const domainFoot = Math.max(
      ...["domain:old.example.com", "domain:older.example.com", "cert:/le/old"].map(
        (id) => at(id).y + at(id).height,
      ),
    )
    expect(rows[0]).toBeGreaterThanOrEqual(domainFoot)
    expect(at("volume:uploads").y).toBeGreaterThan(rows[rows.length - 1])

    // What a line joins is still one diagram: the certificate under its
    // name, the backup to the right of the volume it takes, level with it.
    const domain = at("domain:old.example.com")
    const cert = at("cert:/le/old")
    expect(cert.host).toBe(domain.id)
    expect(cert.y).toBeGreaterThan(domain.y + domain.height)
    expect(cert.x + cert.width / 2).toBeCloseTo(domain.x + domain.width / 2)
    const volume = at("volume:uploads")
    const backup = at("backup:uploads")
    expect(backup.x).toBeGreaterThan(volume.x + volume.width)
    expect(backup.y + backup.height / 2).toBeCloseTo(volume.y + volume.height / 2)
    expect(loose.edges.map((e) => [e.source, e.target, e.shape])).toContainEqual([
      volume.id,
      backup.id,
      "flow",
    ])

    expect(JSON.stringify(detectSystems(map))).toBe(JSON.stringify(detectSystems(map)))
  })

  test("a few things nothing claims share one row", () => {
    const map = serverMap([
      reading("domains", [item("domain:old.example.com", "old.example.com")]),
      reading("repositories", [item("repo:/srv/dotfiles", "dotfiles")]),
      reading("backups", [item("backup:etc", "etc configs")]),
    ])
    const [loose] = detectSystems(map)
    expect(loose.nodes.map((n) => n.itemId)).toEqual([
      "domain:old.example.com",
      "repo:/srv/dotfiles",
      "backup:etc",
    ])
    expect(new Set(loose.nodes.map((n) => n.y))).toEqual(new Set([0]))
    const xs = loose.nodes.map((n) => n.x)
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
  })

  test("a volume is left out only when it is unused and nothing is wired to it", () => {
    const map = serverMap(
      [
        reading("volumes", [
          item("volume:stray", "0030209f", { tone: "idle", state: "unused" }),
          item("volume:kept", "old-uploads", { tone: "idle", state: "unused" }),
          item("volume:busy", "scratch", { state: "in use" }),
        ]),
        reading("backups", [item("backup:uploads", "uploads nightly")]),
      ],
      [link("volume:kept", "backup:uploads", "backup")],
    )
    const [loose, ...others] = detectSystems(map)
    expect(others).toEqual([])
    expect(loose.nodes.map((n) => n.itemId).sort()).toEqual([
      "backup:uploads",
      "volume:busy",
      "volume:kept",
    ])
  })

  test("unused volumes alone draw no system", () => {
    const map = serverMap([
      reading("volumes", [item("volume:stray", "0030209f", { tone: "idle", state: "unused" })]),
    ])
    expect(detectSystems(map)).toEqual([])
  })

  test("an absent module and a reading that never arrived draw nothing", () => {
    const map = serverMap([
      reading("containers", [], { state: "absent" }),
      reading("projects", [], { state: "unread", reason: "Still being read" }),
    ])
    expect(detectSystems(map)).toEqual([])
    expect(detectSystems(undefined)).toEqual([])
  })
})

describe("layoutAtlas", () => {
  test("frames never overlap and keep the rail's order row by row", () => {
    const systems = detectSystems(
      serverMap(
        [
          reading(
            "containers",
            Array.from({ length: 9 }, (_, i) => item(`container:${i}`, `app-${i}`)),
          ),
        ],
        [],
      ),
    )
    const placed = layoutAtlas(systems)
    expect(placed.map((p) => p.system.id)).toEqual(systems.map((s) => s.id))
    for (const a of placed) {
      for (const b of placed) {
        if (a === b) continue
        const apart =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y
        expect(apart).toBe(true)
      }
    }
    // Nine small systems are rows, not one long line.
    expect(new Set(placed.map((p) => p.y)).size).toBeGreaterThan(1)
  })
})

describe("settle", () => {
  test("a dragged box goes where it was put and its satellites follow it", () => {
    const [system] = detectSystems(shop())
    const project = system.nodes.find((n) => n.itemId === "project:1")
    const repo = system.nodes.find((n) => n.itemId === "repo:/srv/shop")
    const out = settle(system, { [project.id]: { x: project.x + 40, y: project.y - 300 } })
    const moved = out.nodes.find((n) => n.id === project.id)
    const followed = out.nodes.find((n) => n.id === repo.id)
    expect(moved.y).toBe(project.y - 300)
    expect(followed.x - repo.x).toBe(40)
    expect(followed.y - repo.y).toBe(-300)
    expect(out.minY).toBeLessThan(0)
  })

  test("a stack's frame is drawn round its containers wherever they are", () => {
    const [system] = detectSystems(shop())
    const web = system.nodes.find((n) => n.itemId === "container:web")
    const out = settle(system, { [web.id]: { x: web.x + 500, y: web.y } })
    const frame = out.frames[0]
    expect(frame.x + frame.width).toBeGreaterThanOrEqual(web.x + 500 + web.width)
  })

  test("nothing moved is the layout itself", () => {
    const [system] = detectSystems(shop())
    const out = settle(system, {})
    expect(out.nodes).toBe(system.nodes)
    expect(out.minX).toBe(0)
    expect(out.maxX).toBe(system.width)
  })
})

describe("wiring", () => {
  test("a box's neighbours are what it is wired to inside its system", () => {
    const [system] = detectSystems(shop())
    const db = system.nodes.find((n) => n.itemId === "db:1")
    const near = [...neighbours(system, db.id)].map((id) => id.split("/").pop()).sort()
    expect(near).toEqual(["backup:1", "container:pg", "db:1", "project:1"])
  })

  test("the sizes a face is drawn at are the layout's", () => {
    const [system] = detectSystems(shop())
    const project = system.nodes.find((n) => n.itemId === "project:1")
    expect([project.width, project.height]).toEqual([FACE_SIZE.hero.width, FACE_SIZE.hero.height])
  })
})

describe("the document", () => {
  test("an older map's arrangement is read as a fresh one", () => {
    const doc = decodeDocument({
      version: 1,
      positions: { "container:a": { x: 1, y: 2 } },
      collapsed: ["branch:jobs"],
      minimap: false,
    })
    expect(doc).toEqual(DEFAULT_DOCUMENT)
    expect(isArranged(doc)).toBe(false)
  })

  test("a version 2 document is read back defensively", () => {
    const doc = decodeDocument({
      version: 2,
      positions: { "system:project:1/db:1": { x: 10, y: 20 }, bad: { x: "no" } },
      focus: "system:project:1",
      viewport: { x: 1, y: 2, zoom: 0 },
    })
    expect(doc.positions).toEqual({ "system:project:1/db:1": { x: 10, y: 20 } })
    expect(doc.focus).toBe("system:project:1")
    expect(doc.viewport).toBeUndefined()
    expect(isArranged(doc)).toBe(true)
    expect(decodeDocument("nonsense")).toEqual(DEFAULT_DOCUMENT)
    // The minimap is gone; a switch an older page saved goes with the next save.
    expect(decodeDocument({ version: 2, positions: {}, minimap: true })).not.toHaveProperty(
      "minimap",
    )
  })

  test("where whole systems were carried is kept, and alone makes the map arranged", () => {
    const doc = decodeDocument({
      version: 2,
      positions: {},
      frames: { "system:stack:data": { x: 1200, y: -40 }, "system:loose": { x: null, y: 0 } },
    })
    expect(doc.frames).toEqual({ "system:stack:data": { x: 1200, y: -40 } })
    expect(isArranged(doc)).toBe(true)
    // Saved before systems could be carried: none was.
    expect(decodeDocument({ version: 2, positions: {} }).frames).toEqual({})
  })
})

describe("a system's frame", () => {
  const shopSystem = () => {
    const systems = detectSystems(shop())
    const [placed] = layoutAtlas(systems)
    return { system: systems[0], placed }
  }

  test("left alone, it is the atlas's size", () => {
    const { system, placed } = shopSystem()
    expect(frameBox(placed, settle(system, {}))).toEqual({
      x: 0,
      y: 0,
      width: placed.width,
      height: placed.height,
    })
  })

  test("it is the size the reader gave it, but never smaller than what is in it", () => {
    const { system, placed } = shopSystem()
    const s = settle(system, {})
    const wide = frameBox(placed, s, { rect: { x: -40, y: -20, width: 3000, height: 2000 } })
    expect(wide).toEqual({ x: -40, y: -20, width: 3000, height: 2000 })
    // Asked for less than its diagram: the diagram's size, whole.
    const small = frameBox(placed, s, { rect: { x: 0, y: 0, width: 10, height: 10 } })
    expect(small.width).toBe(system.width + FRAME.pad * 2)
    expect(small.height).toBe(system.height + FRAME.head + FRAME.pad * 2)
  })

  test("a box dragged past its edge takes the frame with it", () => {
    const { system, placed } = shopSystem()
    const project = system.nodes.find((n) => n.itemId === "project:1")
    const box = frameBox(placed, settle(system, { [project.id]: { x: -300, y: project.y } }))
    expect(box.x).toBe(-300)
    expect(box.x + box.width).toBeGreaterThanOrEqual(placed.width)
  })

  test("folded, it is its head alone, as wide as it was", () => {
    const { system, placed } = shopSystem()
    const box = frameBox(placed, settle(system, {}), { folded: true })
    expect(box.height).toBe(FRAME.head)
    expect(box.width).toBe(placed.width)
  })

  test("it is never drawn narrower than its head needs", () => {
    const { system, placed } = shopSystem()
    const box = frameBox({ ...placed, width: 40 }, { ...settle(system, {}), minX: 0, maxX: 10 })
    expect(box.width).toBe(SECTION_MIN.width)
  })

  test("each kind has its own look until the reader gives it another", () => {
    expect(lookOf("stack")).toEqual({ tint: "green", shape: "folder", folded: false })
    expect(lookOf("pm2").shape).toBe("window")
    expect(lookOf("loose")).toEqual({ tint: null, shape: "outline", folded: false })
    expect(lookOf("project", { tint: "red", folded: true })).toEqual({
      tint: "red",
      shape: "card",
      folded: true,
    })
    // No kind's own colour is one a status speaks in.
    for (const look of Object.values(SYSTEM_LOOK)) expect(["red", "amber"]).not.toContain(look.tint)
  })
})

describe("a box let go of over another", () => {
  test("stands at the nearest place clear of every other box", () => {
    const [system] = detectSystems(shop())
    const project = system.nodes.find((n) => n.itemId === "project:1")
    const db = system.nodes.find((n) => n.itemId === "db:1")
    const positions = { [db.id]: { x: project.x + 10, y: project.y + 10 } }
    const s = settle(system, positions)
    const at = clearDrop(s, db.id, positions)
    const placed = { ...db, ...at }
    for (const other of s.nodes.filter((n) => n.id !== db.id)) {
      expect(overlaps(placed, other)).toBe(false)
    }
  })

  test("one already clear stays where it was put", () => {
    const [system] = detectSystems(shop())
    const db = system.nodes.find((n) => n.itemId === "db:1")
    const positions = { [db.id]: { x: db.x, y: db.y + 2000 } }
    expect(clearDrop(settle(system, positions), db.id, positions)).toEqual(positions[db.id])
  })

  test("one close beside another but over none stays where it was put", () => {
    // A stack's containers are laid out closer than two boxes are kept once
    // one is let go of: put back where it was, or a step along its line, it
    // is not nudged off it.
    const [system] = detectSystems(shop())
    const web = system.nodes.find((n) => n.itemId === "container:web")
    for (const at of [
      { x: web.x, y: web.y },
      { x: web.x + 8, y: web.y },
    ]) {
      const positions = { [web.id]: at }
      expect(clearDrop(settle(system, positions), web.id, positions)).toEqual(at)
    }
  })

  test("a stack's container let go of a little over the next goes back to its place", () => {
    const [system] = detectSystems(shop())
    const web = system.nodes.find((n) => n.itemId === "container:web")
    const positions = { [web.id]: { x: web.x, y: web.y + 20 } }
    const at = clearDrop(settle(system, positions), web.id, positions, {
      from: { x: web.x, y: web.y },
    })
    expect(at).toEqual({ x: web.x, y: web.y })
  })

  test("its stack's frame, grown round it, is not drawn over what is not the stack's", () => {
    const [system] = detectSystems(shop())
    const web = system.nodes.find((n) => n.itemId === "container:web")
    const db = system.nodes.find((n) => n.itemId === "db:1")
    // Let go of just right of the database, far from the stack.
    const positions = { [web.id]: { x: db.x + db.width + 4, y: db.y } }
    const at = clearDrop(settle(system, positions), web.id, positions, {
      from: { x: web.x, y: web.y },
    })
    const after = settle(system, { [web.id]: at })
    const [frame] = after.frames
    const members = new Set(after.nodes.filter((n) => n.frame === frame.itemId).map((n) => n.id))
    for (const other of after.nodes.filter((n) => !members.has(n.id))) {
      expect(overlaps(frame, other)).toBe(false)
    }
  })

  test("a stack's container lands as near with a box standing close by its stack's frame", () => {
    const [system] = detectSystems(shop())
    const [frame] = settle(system, {}).frames
    const web = system.nodes.find((n) => n.itemId === "container:web")
    const worker = system.nodes.find((n) => n.itemId === "container:worker")
    const pg = system.nodes.find((n) => n.itemId === "container:pg")
    const from = { x: worker.x, y: worker.y }
    const drop = (base) => {
      const positions = { ...base, [worker.id]: { x: worker.x + 30, y: web.y + 30 } }
      return clearDrop(settle(system, positions), worker.id, positions, { from })
    }
    const alone = drop({})
    expect(alone).not.toEqual(from)
    // The reader put the database's container just over the stack's frame, or just under it,
    // closer than two boxes keep: the container let go of on the next still lands where it
    // would have, on either side.
    for (const y of [frame.y - 5 - pg.height, frame.y + frame.height + 5]) {
      const near = { [pg.id]: { x: pg.x, y } }
      expect(clearDrop(settle(system, near), pg.id, near)).toEqual(near[pg.id])
      expect(drop(near)).toEqual(alone)
    }
  })

  test("what hangs under a stack's container takes the stack's frame with it, over nothing", () => {
    const map = shop()
    map.links.push(link("container:worker", "repo:/srv/shop", "workdir"))
    const [system] = detectSystems(map)
    const worker = system.nodes.find((n) => n.itemId === "container:worker")
    const checkout = system.nodes.find((n) => n.host === worker.id)
    const s0 = settle(system, {})
    const outside = s0.nodes.filter(
      (n) => n.frame !== s0.frames[0].itemId && n.host !== worker.id && n.id !== worker.id,
    )
    // Let go of far off, beside each box that is not the stack's in turn.
    for (const o of outside) {
      const positions = { [checkout.id]: { x: o.x + o.width + 2, y: o.y } }
      const at = clearDrop(settle(system, positions), checkout.id, positions, {
        from: { x: checkout.x, y: checkout.y },
      })
      const after = settle(system, { [checkout.id]: at })
      const [frame] = after.frames
      for (const n of after.nodes.filter(
        (n) => n.frame !== frame.itemId && n.host !== worker.id && n.id !== worker.id,
      )) {
        expect(overlaps(frame, n), `${o.itemId}: frame over ${n.itemId}`).toBe(false)
      }
    }
  })

  test("its stack's frame holds what hangs under its containers, and a box kept in place moves none", () => {
    const map = shop()
    // The worker's checkout hangs under it, inside the stack's frame.
    map.links.push(link("container:worker", "repo:/srv/shop", "workdir"))
    const [system] = detectSystems(map)
    const worker = system.nodes.find((n) => n.itemId === "container:worker")
    const hanging = system.nodes.filter((n) => n.host === worker.id)
    expect(hanging.length).toBeGreaterThan(0)
    const atlas = settle(system, {}).frames
    // Kept where the atlas puts it: nothing about it is redrawn.
    expect(settle(system, { [worker.id]: { x: worker.x, y: worker.y } }).frames).toEqual(atlas)
    // Moved, its frame is drawn round it and what hangs under it.
    const moved = settle(system, { [worker.id]: { x: worker.x + 40, y: worker.y } })
    const [frame] = moved.frames
    for (const n of moved.nodes.filter((n) => n.host === worker.id)) {
      expect(frame.y + frame.height).toBeGreaterThanOrEqual(n.y + n.height)
      expect(frame.x + frame.width).toBeGreaterThanOrEqual(n.x + n.width)
    }
  })

  test("stepped into another, it stops against it, and the next step takes it past", () => {
    const [system] = detectSystems(shop())
    const db = system.nodes.find((n) => n.itemId === "db:1")
    const s0 = settle(system, {})
    // The nearest box under the database, across from it.
    const below = s0.nodes
      .filter((n) => n.id !== db.id && n.y > db.y + db.height && n.x < db.x + db.width)
      .filter((n) => n.x + n.width > db.x)
      .sort((a, b) => a.y - b.y)[0]
    expect(below).toBeDefined()
    const step = (from, by) => {
      const positions = { [db.id]: { x: from.x, y: from.y + by } }
      return clearDrop(settle(system, positions), db.id, positions, {
        from,
        toward: { x: 0, y: 1 },
      })
    }
    const home = { x: db.x, y: db.y }
    // A step that would land it over the box under it: it goes as far as it can.
    const first = step(home, below.y - db.height - db.y + 8)
    expect(first).toEqual({ x: db.x, y: below.y - 12 - db.height })
    // From there, a step on takes it past, on the same line.
    const second = step(first, 40)
    expect(second.x).toBe(db.x)
    expect(second.y).toBeGreaterThan(below.y)
    const after = settle(system, { [db.id]: second })
    const placed = after.nodes.find((n) => n.id === db.id)
    for (const other of after.nodes.filter((n) => n.id !== db.id && n.host !== db.id)) {
      expect(overlaps(placed, other)).toBe(false)
    }
  })

  test("what hangs under it moves with it and is counted as part of it", () => {
    const [system] = detectSystems(shop())
    const project = system.nodes.find((n) => n.itemId === "project:1")
    const repo = system.nodes.find((n) => n.itemId === "repo:/srv/shop")
    const db = system.nodes.find((n) => n.itemId === "db:1")
    // The deployment put so its checkout would land on the database.
    const positions = {
      [project.id]: { x: db.x + project.x - repo.x, y: db.y + project.y - repo.y },
    }
    const s = settle(system, positions)
    const at = clearDrop(s, project.id, positions)
    const after = settle(system, { [project.id]: at })
    const checkout = after.nodes.find((n) => n.id === repo.id)
    const moved = after.nodes.find((n) => n.id === project.id)
    for (const other of after.nodes.filter((n) => n.id !== repo.id && n.id !== project.id)) {
      expect(overlaps(checkout, other)).toBe(false)
      expect(overlaps(moved, other)).toBe(false)
    }
  })
})

describe("a frame's look in the document", () => {
  test("is read back defensively, keeping only what the canvas can use", () => {
    const doc = decodeDocument({
      version: 2,
      positions: {},
      sections: {
        "system:project:1": {
          rect: { x: -10, y: 0, width: 900, height: 600 },
          tint: "red",
          shape: "folder",
          folded: true,
        },
        "system:stack:data": { tint: "beige", shape: "hexagon", rect: { x: 0, width: 4 } },
        "system:pm2:bot": "nonsense",
      },
    })
    expect(doc.sections).toEqual({
      "system:project:1": {
        rect: { x: -10, y: 0, width: 900, height: 600 },
        tint: "red",
        shape: "folder",
        folded: true,
      },
    })
    expect(isArranged(doc)).toBe(true)
    // Saved before frames could be shaped: none was.
    expect(decodeDocument({ version: 2, positions: {} }).sections).toEqual({})
  })

  test("a colour, an outline or a fold is not an arrangement Tidy up puts back", () => {
    const doc = decodeDocument({
      version: 2,
      positions: {},
      sections: { "system:project:1": { tint: "red", folded: true } },
    })
    expect(isArranged(doc)).toBe(false)
  })

  test("Tidy up forgets every size and keeps every look", () => {
    expect(
      withoutSizes({
        a: { rect: { x: 0, y: 0, width: 1, height: 1 }, tint: "red" },
        b: { rect: { x: 0, y: 0, width: 1, height: 1 } },
      }),
    ).toEqual({ a: { tint: "red" } })
  })

  test("a change to one look leaves the others, and a look with nothing left goes", () => {
    const sections = { a: { tint: "red" }, b: { folded: true } }
    expect(withLook(sections, "a", { shape: "window" })).toEqual({
      a: { tint: "red", shape: "window" },
      b: { folded: true },
    })
    expect(withLook(sections, "b", { folded: false })).toEqual({ a: { tint: "red" } })
    expect(withLook(sections, "a", { tint: undefined })).toEqual({ b: { folded: true } })
    expect(withLook(sections, "a", null)).toEqual({ b: { folded: true } })
  })
})
