import { describe, expect, test } from "bun:test"
import {
  bindingOf,
  bucketCounts,
  chipCounts,
  chipOf,
  eventFacts,
  exitCodeOf,
  hostNetworked,
  logServices,
  networkRates,
  networkShortName,
  readingOf,
  rowChanges,
  serviceChanges,
  serviceReadings,
  servicesRunning,
  stackNetworkRows,
  stackNetworks,
  stackPorts,
  stackUsage,
  stackVerdict,
  stateDetail,
  wayLabel,
  wayRuns,
  waysIn,
} from "./stack-service-readings"
import { exitWords } from "./words"
import { foldRestarts } from "@/lib/docker-events"

const NOW = Date.UTC(2026, 9, 8, 12, 0, 0)
const ago = (ms) => new Date(NOW - ms).toISOString()
const SEC = 1000
const MIN = 60 * SEC

const service = (over) => ({
  name: "web",
  container: "c-web",
  state: "running",
  status: "Up 2 hours",
  image: "nginx:alpine",
  ports: [],
  ...over,
})

const container = (over) => ({
  id: "c-web",
  name: "shop-web-1",
  names: ["shop-web-1"],
  image: "nginx:alpine",
  state: "running",
  status: "Up 2 hours",
  uptimeSeconds: 7200,
  ports: [],
  labels: {},
  networks: ["shop_default"],
  composeStack: "shop",
  composeService: "web",
  exposure: [],
  hasHealthcheck: false,
  inspected: true,
  ...over,
})

const event = (msAgo, action, over = {}) => ({
  time: ago(msAgo),
  type: "container",
  action,
  name: "shop-worker-1",
  id: "c-worker",
  stack: "shop",
  service: "worker",
  message: "",
  level: action === "die" && over.exitCode && over.exitCode !== "0" ? "error" : "info",
  source: "compose",
  ...over,
})

const read = (over) =>
  serviceReadings({
    services: [service()],
    orphans: [],
    containers: [],
    stats: {},
    rates: {},
    trends: new Map(),
    events: [],
    now: NOW,
    ...over,
  })

describe("exit codes", () => {
  test("are read from the exited and the restarting status", () => {
    expect(exitCodeOf("Exited (137) 3 minutes ago")).toBe(137)
    expect(exitCodeOf("Restarting (1) 8 seconds ago")).toBe(1)
    expect(exitCodeOf("Up 2 hours")).toBeUndefined()
  })

  test("are said in words", () => {
    expect(exitWords(0)).toBe("exited cleanly")
    expect(exitWords(137)).toBe("killed")
    expect(exitWords(137, true)).toBe("killed for memory")
    expect(exitWords(1)).toBe("exit 1")
  })
})

describe("serviceReadings", () => {
  test("reads a service from the socket's container before the poll", () => {
    const [web] = read({
      services: [service({ state: "running" })],
      containers: [container({ state: "exited", status: "Exited (1) a minute ago" })],
    })
    expect(web.state).toBe("exited")
    expect(web.bucket).toBe("failing")
    expect(web.word).toBe("Crashed")
    expect(web.exitCode).toBe(1)
  })

  test("a deliberate stop is stopped, not crashed", () => {
    const [web] = read({
      services: [service({ state: "exited", status: "Exited (143) 2 days ago" })],
    })
    expect(web.bucket).toBe("stopped")
    expect(web.word).toBe("Stopped")
  })

  test("a 137 the OOM killer caused is out of memory", () => {
    const [web] = read({
      services: [service({ state: "exited", status: "Exited (137) a minute ago" })],
      events: [
        event(60 * SEC, "oom", { id: "c-web", service: "web" }),
        event(60 * SEC - 200, "die", { id: "c-web", service: "web", exitCode: "137" }),
      ],
    })
    expect(web.oomKilled).toBe(true)
    expect(web.bucket).toBe("failing")
    expect(web.word).toBe("Out of memory")
  })

  // The Stacks page's strip and the overview read the listing's verdict
  // where the log has lost the exit (a restart of the dashboard), and the
  // stack's own page says what they say; where the log has the exit, its word.
  test("a 137 the log has lost reads Docker's verdict off the listing", () => {
    const killed = container({
      state: "exited",
      status: "Exited (137) a minute ago",
      oomKilled: true,
    })
    const [web] = read({ containers: [killed] })
    expect(web.word).toBe("Out of memory")
    const [stopped] = read({
      containers: [killed],
      events: [event(60 * SEC, "die", { id: "c-web", service: "web", exitCode: "137" })],
    })
    expect(stopped.word).toBe("Stopped")
    // A log whose latest word is a start has not seen the exit yet.
    const [behind] = read({
      containers: [killed],
      events: [event(300 * SEC, "start", { id: "c-web", service: "web" })],
    })
    expect(behind.word).toBe("Out of memory")
  })

  test("unhealthy and still starting are told apart from running", () => {
    const [a, b, c] = read({
      services: [
        service({ name: "a", container: "1", health: "unhealthy" }),
        service({ name: "b", container: "2", health: "starting" }),
        service({ name: "c", container: "3", health: "healthy" }),
      ],
    })
    expect([a.bucket, b.bucket, c.bucket]).toEqual(["failing", "starting", "running"])
    expect([a.word, b.word, c.word]).toEqual(["Unhealthy", "Starting", "Running"])
  })

  test("a service compose never created is missing, and has no container", () => {
    const [search] = read({
      services: [service({ name: "search", container: "", state: "missing", missing: true })],
    })
    expect(search.bucket).toBe("missing")
    expect(search.word).toBe("Not created")
    expect(search.containerId).toBeUndefined()
  })

  test("orders worst first, then by name, and joins the live frame", () => {
    const stat = { id: "c-web", cpuPercent: 3, memUsage: 1 }
    const readings = read({
      services: [
        service({ name: "web" }),
        service({ name: "db", container: "c-db", state: "restarting", status: "Restarting (1)" }),
        service({ name: "api", container: "c-api" }),
      ],
      stats: { "c-web": stat },
    })
    expect(readings.map((r) => r.key)).toEqual(["db", "api", "web"])
    expect(readings.find((r) => r.key === "web").stat).toBe(stat)
    expect(readings.find((r) => r.key === "db").stat).toBeUndefined()
  })

  test("marks an orphan and gives every service its lane", () => {
    const [web] = read({ orphans: ["web"] })
    expect(web.orphan).toBe(true)
    expect(web.lane).toMatch(/^var\(--tag-/)
  })
})

describe("eventFacts", () => {
  /** Exits 1 five times and comes back, then is down between two tries. */
  const loop = [
    event(9 * MIN, "start"),
    ...[483, 388, 293, 198, 103].flatMap((s) => [
      event(s * SEC, "die", { exitCode: "1" }),
      event((s - 4) * SEC, "start"),
    ]),
    event(8 * SEC, "die", { exitCode: "1" }),
  ]

  test("finds the restart loop behind the newest exit", () => {
    const facts = eventFacts(foldRestarts(loop), NOW)
    expect(facts.get("c-worker").loop?.times).toBe(5)
    expect(facts.get("c-worker").loop?.exitCode).toBe("1")
    expect(facts.get("c-worker").oomKilled).toBe(false)
  })

  test("a loop long over is history", () => {
    const facts = eventFacts(foldRestarts(loop), NOW + 60 * MIN)
    expect(facts.get("c-worker").loop).toBeUndefined()
  })

  test("a restarting service carries its loop", () => {
    const [worker] = read({
      services: [
        service({
          name: "worker",
          container: "c-worker",
          state: "restarting",
          status: "Restarting (1) 8 seconds ago",
        }),
      ],
      events: loop,
    })
    expect(worker.word).toBe("Restarting")
    expect(worker.loop?.times).toBe(5)
  })
})

describe("stateDetail", () => {
  test("a running service says how long, ticking from its start, and what checks it", () => {
    const [web] = read({
      containers: [container({ startedAt: ago(26 * MIN + 5 * SEC), health: "healthy" })],
    })
    expect(stateDetail(web, NOW)).toEqual({ text: "up 26m 5s · healthy" })
    expect(stateDetail(web, NOW + 10 * SEC)).toEqual({ text: "up 26m 15s · healthy" })
  })

  test("says when nothing is checking it, and when its check fails", () => {
    const [unchecked] = read({ containers: [container({ uptimeSeconds: 7200 })] })
    expect(stateDetail(unchecked, NOW)?.text).toBe("up 2h · no health check")
    const [failing] = read({
      containers: [container({ uptimeSeconds: 7200, health: "unhealthy" })],
    })
    expect(stateDetail(failing, NOW)).toEqual({ text: "failing its check · up 2h", tone: "danger" })
  })

  test("a crash and a clean stop say their exit and when", () => {
    const [crashed] = read({
      containers: [container({ state: "exited", status: "Exited (1) About a minute ago" })],
    })
    expect(stateDetail(crashed, NOW)).toEqual({ text: "exit 1 · a minute ago", tone: "danger" })
    const [stopped] = read({
      containers: [container({ state: "exited", status: "Exited (0) 2 days ago" })],
    })
    expect(stateDetail(stopped, NOW)).toEqual({ text: "exited cleanly · 2 days ago" })
  })

  test("a restart loop is counted", () => {
    const [worker] = read({
      services: [service({ name: "worker", container: "c-worker", state: "restarting" })],
      containers: [
        container({
          id: "c-worker",
          composeService: "worker",
          state: "restarting",
          status: "Restarting (1) 8 seconds ago",
        }),
      ],
      events: [
        event(9 * MIN, "start"),
        event(7 * MIN, "die", { exitCode: "1" }),
        event(7 * MIN - 4 * SEC, "start"),
        event(5 * MIN, "die", { exitCode: "1" }),
        event(5 * MIN - 4 * SEC, "start"),
        event(8 * SEC, "die", { exitCode: "1" }),
      ],
    })
    expect(stateDetail(worker, NOW)).toEqual({
      text: "restarted ×2 in 2m 4s · exit 1",
      tone: "danger",
    })
  })

  test("a service never created says so", () => {
    const [search] = read({
      services: [service({ name: "search", container: "", state: "missing", missing: true })],
    })
    expect(stateDetail(search, NOW)?.text).toBe("in the compose file, never created")
  })
})

describe("stackVerdict", () => {
  let named = 0
  const reading = (bucket, over = {}) => ({
    bucket,
    orphan: false,
    finished: false,
    service: { name: `s${++named}` },
    ...over,
  })

  test("says the worst thing, counted", () => {
    expect(
      stackVerdict([reading("failing"), reading("missing"), reading("running")], true),
    ).toEqual({ tone: "danger", label: "1 service failing", bucket: "failing" })
    expect(stackVerdict([reading("missing"), reading("running")], true).label).toBe(
      "1 service not created",
    )
    expect(stackVerdict([reading("running"), reading("running")], true).label).toBe("All 2 running")
    expect(stackVerdict([reading("stopped"), reading("running")], true).label).toBe(
      "1 of 2 stopped",
    )
    expect(stackVerdict([reading("stopped")], true).label).toBe("Stopped")
    expect(stackVerdict([reading("paused")], true)).toMatchObject({
      label: "Paused",
      bucket: "paused",
    })
    expect(stackVerdict([reading("paused"), reading("running")], true)).toMatchObject({
      label: "1 of 2 paused",
      bucket: "paused",
    })
    expect(stackVerdict([reading("paused"), reading("stopped")], true)).toMatchObject({
      label: "1 of 2 stopped",
      bucket: "stopped",
    })
  })

  test("counts a scaled service once, by the replica that says the most", () => {
    const web = { name: "web" }
    const db = { name: "db" }
    // Two replicas up and the database down is one of two services, not of three.
    expect(
      stackVerdict(
        [
          reading("running", { service: web }),
          reading("running", { service: web }),
          reading("stopped", { service: db }),
        ],
        true,
      ).label,
    ).toBe("1 of 2 stopped")
    // Two failing replicas are one failing service.
    expect(
      stackVerdict(
        [reading("failing", { service: web }), reading("failing", { service: web })],
        true,
      ).label,
    ).toBe("1 service failing")
    // A service with one replica up is up, as the count beside the verdict says.
    expect(
      stackVerdict(
        [reading("stopped", { service: web }), reading("running", { service: web })],
        true,
      ).label,
    ).toBe("Running")
    // A replica that finished does not hide one that is down.
    expect(
      stackVerdict(
        [
          reading("stopped", { service: web, finished: true }),
          reading("stopped", { service: web }),
          reading("running", { service: db }),
        ],
        true,
      ).label,
    ).toBe("1 of 2 stopped")
  })

  test("a stack with nothing created is not deployed", () => {
    expect(stackVerdict([reading("missing")], false).label).toBe("Not deployed")
    expect(stackVerdict([], true).label).toBe("Not deployed")
  })

  test("counts an orphan after everything that is failing", () => {
    expect(stackVerdict([reading("running", { orphan: true })], true).label).toBe(
      "1 service not in the compose file",
    )
  })

  test("buckets count every service once", () => {
    const counts = bucketCounts([reading("failing"), reading("running"), reading("running")])
    expect(counts).toEqual({
      failing: 1,
      starting: 0,
      missing: 0,
      stopped: 0,
      paused: 0,
      running: 2,
    })
  })
})

describe("serviceChanges", () => {
  test("folds a loop into one line and keeps the exit that ended it", () => {
    const changes = serviceChanges([
      event(9 * MIN, "start"),
      event(7 * MIN, "die", { exitCode: "1" }),
      event(7 * MIN - 4 * SEC, "start"),
      event(5 * MIN, "die", { exitCode: "1" }),
      event(5 * MIN - 4 * SEC, "start"),
      event(10 * SEC, "die", { exitCode: "1" }),
    ])
    expect(changes.map((c) => c.verb)).toEqual([
      "exited 1",
      "restarted ×2 in 2 min · exit 1",
      "started",
    ])
    expect(changes[0].tone).toBe("danger")
  })

  test("says an OOM kill on the exit it caused", () => {
    const changes = serviceChanges([
      event(MIN, "oom"),
      event(MIN - 300, "die", { exitCode: "137", level: "error" }),
    ])
    expect(changes).toHaveLength(1)
    expect(changes[0].verb).toBe("killed for memory")
  })

  test("a passing check is news only after a failing one", () => {
    const changes = serviceChanges([
      event(20 * MIN, "health_status: healthy"),
      event(14 * MIN, "health_status: unhealthy"),
      event(13 * MIN, "health_status: healthy"),
    ])
    expect(changes.map((c) => c.verb)).toEqual(["passing its check again", "failing its check"])
  })

  test("a clean exit and a deliberate stop are not failures", () => {
    const [clean] = serviceChanges([event(MIN, "die", { exitCode: "0" })])
    expect(clean).toMatchObject({ verb: "exited cleanly", tone: "stopped" })
    const [stopped] = serviceChanges([event(MIN, "die", { exitCode: "143", level: "error" })])
    expect(stopped).toMatchObject({ verb: "stopped", tone: "stopped" })
  })

  test("leaves out what only leads to an exit or a start", () => {
    expect(serviceChanges([event(MIN, "create"), event(MIN, "kill"), event(MIN, "stop")])).toEqual(
      [],
    )
  })
})

describe("networkRates", () => {
  const frame = (ts, rx, tx, over = {}) => ({ id: "c", ts, netRx: rx, netTx: tx, ...over })

  test("measures bytes a second between two frames", () => {
    const rates = networkRates({ c: frame(ago(2000), 1000, 0) }, [frame(ago(0), 5000, 2000)])
    expect(rates.c).toEqual({ rx: 2000, tx: 1000 })
  })

  test("has no rate across a restart, a frame too close, or the host's network", () => {
    expect(networkRates({ c: frame(ago(2000), 5000, 0) }, [frame(ago(0), 10, 0)]).c).toBeUndefined()
    expect(networkRates({ c: frame(ago(100), 0, 0) }, [frame(ago(0), 10, 0)]).c).toBeUndefined()
    expect(
      networkRates({ c: frame(ago(2000), 0, 0) }, [
        frame(ago(0), 10, 0, { networkAvailable: false }),
      ]).c,
    ).toBeUndefined()
  })
})

describe("ways in and networks", () => {
  test("a port bound to every interface over IPv4 and IPv6 is one way in", () => {
    const ways = waysIn([
      {
        key: "web",
        service: service({
          ports: [
            { ip: "0.0.0.0", privatePort: 80, publicPort: 8080, type: "tcp" },
            { ip: "::", privatePort: 80, publicPort: 8080, type: "tcp" },
            { privatePort: 9000, type: "tcp" },
          ],
        }),
      },
      {
        key: "api",
        service: service({
          ports: [{ ip: "127.0.0.1", privatePort: 3000, publicPort: 3000, type: "tcp" }],
        }),
      },
    ])
    expect(ways.map((w) => [w.hostPort, w.binding, w.targets])).toEqual([
      [3000, "loopback", [{ service: "api", port: 3000 }]],
      [8080, "all", [{ service: "web", port: 80 }]],
    ])
  })

  test("binds name the three answers that differ", () => {
    expect(bindingOf(undefined)).toBe("all")
    expect(bindingOf("::")).toBe("all")
    expect(bindingOf("127.0.0.1")).toBe("loopback")
    expect(bindingOf("10.0.0.4")).toBe("address")
  })

  test("networks list their services, the busiest first", () => {
    const networks = stackNetworks([
      { key: "web", container: container({ networks: ["shop_frontend"] }) },
      { key: "api", container: container({ networks: ["shop_frontend", "shop_backend"] }) },
      { key: "db", container: container({ networks: ["shop_backend"] }) },
      { key: "search", container: undefined },
    ])
    expect(networks).toEqual([
      { name: "shop_backend", services: ["api", "db"] },
      { name: "shop_frontend", services: ["api", "web"] },
    ])
    expect(networkShortName("shop_backend", "shop")).toBe("backend")
    expect(networkShortName("proxy", "shop")).toBe("proxy")
  })
})

describe("a scaled service", () => {
  test("is a row a replica, each named by its number, worst first within the service", () => {
    const rows = read({
      services: [
        service({
          name: "web",
          container: "w2",
          state: "exited",
          status: "Exited (1) 1 minute ago",
        }),
        service({ name: "web", container: "w1" }),
        service({ name: "db", container: "d1" }),
      ],
      containers: [
        container({ id: "w1", name: "shop-web-1", composeService: "web" }),
        container({
          id: "w2",
          name: "shop-web-2",
          composeService: "web",
          state: "exited",
          status: "Exited (1) 1 minute ago",
        }),
        container({ id: "d1", name: "shop-db-1", composeService: "db" }),
      ],
    })
    expect(rows.map((r) => [r.key, r.replica, r.bucket])).toEqual([
      ["web #2", 2, "failing"],
      ["db", undefined, "running"],
      ["web", 1, "running"],
    ])
    // Compose's verbs name the service, whichever replica the row is.
    expect(rows[0].service.name).toBe("web")
  })

  test("numbers the replicas its containers' names do not", () => {
    const rows = read({
      services: [
        service({ name: "web", container: "x" }),
        service({ name: "web", container: "y" }),
      ],
    })
    expect(rows.map((r) => r.key).sort()).toEqual(["web", "web #2"])
  })
})

describe("a scaled service is one service", () => {
  const exited = { state: "exited", status: "Exited (1) 1 minute ago" }
  const replicas = (names, over = {}) =>
    names.map((name, i) => container({ id: `w${i + 1}`, name, composeService: "web", ...over[i] }))

  test("counts services running, not replica rows", () => {
    // Three replicas of web run and db is down: one service of two runs,
    // where the rows would say three of two.
    const rows = read({
      services: [
        service({ name: "web", container: "w1" }),
        service({ name: "web", container: "w2" }),
        service({ name: "web", container: "w3" }),
        service({ name: "db", container: "d1", ...exited }),
      ],
      containers: replicas(["shop-web-1", "shop-web-2", "shop-web-3"]),
    })
    expect(bucketCounts(rows).running).toBe(3)
    expect(servicesRunning(rows)).toEqual({ running: 1, total: 2 })
  })

  test("a service runs while any replica does, and an orphan is not the stack's", () => {
    const rows = read({
      services: [
        service({ name: "web", container: "w1", ...exited }),
        service({ name: "web", container: "w2" }),
        service({ name: "old", container: "o1" }),
      ],
      containers: replicas(["shop-web-1", "shop-web-2"], [exited]),
      orphans: ["old"],
    })
    expect(servicesRunning(rows)).toEqual({ running: 1, total: 1 })
  })

  test("is one log source, named by the service compose knows", () => {
    const rows = read({
      services: [
        service({ name: "web", container: "w1", ...exited }),
        service({ name: "web", container: "w2" }),
        service({ name: "queue", container: "", state: "", status: "", missing: true }),
        service({ name: "old", container: "o1", ...exited }),
      ],
      containers: replicas(["shop-web-1", "shop-web-2"], [exited]),
      orphans: ["old"],
    })
    expect(rows.map((r) => r.key)).toContain("web #2")
    const sources = logServices(rows).sort((a, b) => a.service.localeCompare(b.service))
    expect(sources).toEqual([
      { service: "old", state: "exited" },
      { service: "web", state: "running" },
    ])
  })

  test("its name finds its own row, or its first replica's where it has none", () => {
    // Scaled down from three: only the second and third containers are left.
    const rows = read({
      services: [
        service({ name: "web", container: "w2" }),
        service({ name: "web", container: "w3", ...exited }),
      ],
      containers: [
        container({ id: "w2", name: "shop-web-2", composeService: "web" }),
        container({ id: "w3", name: "shop-web-3", composeService: "web", ...exited }),
      ],
    })
    expect(rows.map((r) => r.key).sort()).toEqual(["web #2", "web #3"])
    // The rows are worst first, so the stopped third replica leads them; the
    // name means the lowest-numbered one.
    expect(rows[0].key).toBe("web #3")
    expect(readingOf(rows, "web")?.containerId).toBe("w2")
    expect(readingOf(rows, "web #2")?.containerId).toBe("w2")
    expect(readingOf(rows, "web #3")?.containerId).toBe("w3")
    expect(readingOf(rows, "db")).toBeUndefined()
  })

  test("a change is named by the replica it happened to, and opens that one", () => {
    const rows = read({
      services: [
        service({ name: "web", container: "w1" }),
        service({ name: "web", container: "w2", ...exited }),
      ],
      containers: replicas(["shop-web-1", "shop-web-2"], [{}, exited]),
    })
    const changes = rowChanges(
      [
        { key: "a", at: 2, service: "web", containerId: "w2", verb: "exited", tone: "danger" },
        { key: "b", at: 1, service: "web", containerId: "w1", verb: "started", tone: "running" },
        // A container a recreate replaced is not a row: it keeps the service's name.
        { key: "c", at: 0, service: "web", containerId: "gone", verb: "exited", tone: "stopped" },
      ],
      rows,
    )
    expect(changes.map((c) => c.service)).toEqual(["web #2", "web", "web"])
    expect(readingOf(rows, changes[0].service)?.containerId).toBe("w2")
  })
})

describe("a way in as a row says it", () => {
  test("names the protocol and the address where they are not the usual", () => {
    const ways = waysIn([
      {
        key: "dns",
        service: service({
          name: "dns",
          ports: [
            { ip: "0.0.0.0", privatePort: 53, publicPort: 53, type: "tcp" },
            { ip: "0.0.0.0", privatePort: 53, publicPort: 53, type: "udp" },
            { ip: "127.0.0.1", privatePort: 5432, publicPort: 5432, type: "tcp" },
            { ip: "192.0.2.4", privatePort: 80, publicPort: 8080, type: "tcp" },
          ],
        }),
      },
    ])
    expect(ways.map(wayLabel).sort()).toEqual(["127.0.0.1:5432", "192.0.2.4:8080", "53", "53/udp"])
  })

  const ways = (ports) => waysIn([{ key: "app", service: service({ name: "app", ports }) }])
  const port = (ip, publicPort, type = "tcp", privatePort = publicPort) => ({
    ip,
    privatePort,
    publicPort,
    type,
  })

  test("puts an IPv6 address in brackets, as the Ports table does", () => {
    // `2001:db8::4:8080` is another address, not port 8080 on this one.
    const rows = ways([port("2001:db8::4", 8080), port("::1", 5432)])
    expect(rows.map(wayLabel)).toEqual(["[::1]:5432", "[2001:db8::4]:8080"])
    const app = service({ name: "app", ports: [port("2001:db8::4", 8080), port("::1", 5432)] })
    expect(stackPorts([{ key: "app", service: app }], []).map((p) => p.published)).toEqual([
      "[::1]:5432",
      "[2001:db8::4]:8080",
    ])
  })

  test("says a port bound to this server only by the address it is bound to", () => {
    // Both halves of a loopback pair are one way in, said by its IPv4 half
    // whichever Docker lists first; one bound to ::1 alone is said so.
    expect(ways([port("::1", 5432), port("127.0.0.1", 5432)]).map(wayLabel)).toEqual([
      "127.0.0.1:5432",
    ])
    expect(ways([port("::1", 6379)]).map(wayLabel)).toEqual(["[::1]:6379"])
  })

  test("names each host a port is bound to twice", () => {
    const rows = ways([port("192.0.2.4", 8080, "tcp", 80), port("198.51.100.7", 8080, "tcp", 80)])
    expect(wayRuns(rows).map((r) => r.label)).toEqual(["192.0.2.4:8080", "198.51.100.7:8080"])
  })

  test("says a published range once, by its first and last port", () => {
    const range = Array.from({ length: 101 }, (_, i) => port("0.0.0.0", 8000 + i))
    const runs = wayRuns(ways([...range, port("0.0.0.0", 53, "udp"), port("0.0.0.0", 54, "udp")]))
    expect(runs.map((r) => r.label)).toEqual(["53–54/udp", "8000–8100"])
    expect(runs[1].ways).toHaveLength(101)
    // A gap starts a new run, and TCP and UDP on one number are two.
    expect(
      wayRuns(ways([port("0.0.0.0", 53), port("0.0.0.0", 53, "udp"), port("0.0.0.0", 55)])).map(
        (r) => r.label,
      ),
    ).toEqual(["53", "53/udp", "55"])
  })

  test("reads a long list of ways in one pass", () => {
    const many = Array.from({ length: 20_000 }, (_, i) => port("0.0.0.0", 10_000 + 2 * i))
    const started = performance.now()
    expect(wayRuns(ways(many))).toHaveLength(20_000)
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})

describe("a job that ran and ended", () => {
  const job = (events) =>
    read({
      services: [
        service({
          name: "migrate",
          container: "c-worker",
          state: "exited",
          status: "Exited (0) 5 minutes ago",
        }),
      ],
      events,
    })

  test("is finished when nothing asked it to stop", () => {
    const [row] = job([event(6 * MIN, "start"), event(5 * MIN, "die", { exitCode: "0" })])
    expect(row).toMatchObject({ finished: true, word: "Finished", bucket: "stopped" })
    expect(stackVerdict([row], true)).toEqual({ tone: "stopped", label: "Finished" })
  })

  // Its row says Finished, so the chip it is counted under does too, and
  // the Stopped chip counts only what is down.
  test("is counted under a Finished chip, not Stopped", () => {
    const [done] = job([event(6 * MIN, "start"), event(5 * MIN, "die", { exitCode: "0" })])
    const [stopped] = job([
      event(6 * MIN, "start"),
      event(5 * MIN + 2 * SEC, "kill", { signal: "15" }),
      event(5 * MIN, "die", { exitCode: "0" }),
    ])
    expect(chipOf(done)).toBe("finished")
    expect(chipOf(stopped)).toBe("stopped")
    expect(chipCounts([done, stopped])).toMatchObject({ finished: 1, stopped: 1 })
    expect(chipCounts([stopped]).finished).toBe(0)
    // The verdict still counts in buckets, where a job that ran is stopped.
    expect(bucketCounts([done]).stopped).toBe(1)
  })

  test("is stopped when a stop asked for its clean exit, and when the log has no word", () => {
    const [stopped] = job([
      event(6 * MIN, "start"),
      event(5 * MIN + 2 * SEC, "kill", { signal: "15" }),
      event(5 * MIN, "die", { exitCode: "0" }),
    ])
    expect(stopped).toMatchObject({ finished: false, word: "Stopped" })
    const [unknown] = job([])
    expect(unknown).toMatchObject({ finished: false, word: "Stopped" })
  })

  test("takes the server's word where the page's events hold no exit of it", () => {
    const settled = (events, finished) =>
      read({
        services: [
          service({
            name: "migrate",
            container: "c-worker",
            state: "exited",
            status: "Exited (0) 5 minutes ago",
            finished,
          }),
        ],
        events,
      })
    // The list read the exit from the whole log; the page's window lost it.
    expect(settled([], true)[0]).toMatchObject({ finished: true, word: "Finished" })
    // The page's own log, where it has the exit, is newer than the server's read.
    const asked = [
      event(6 * MIN, "start"),
      event(5 * MIN + 2 * SEC, "kill", { signal: "15" }),
      event(5 * MIN, "die", { exitCode: "0" }),
    ]
    expect(settled(asked, true)[0]).toMatchObject({ finished: false, word: "Stopped" })
    expect(settled([], false)[0]).toMatchObject({ finished: false, word: "Stopped" })
  })

  test("does not make a running stack read as stopped", () => {
    const rows = read({
      services: [
        service({ name: "web" }),
        service({
          name: "migrate",
          container: "c-worker",
          state: "exited",
          status: "Exited (0) 5 minutes ago",
        }),
      ],
      events: [event(5 * MIN, "die", { exitCode: "0" })],
    })
    expect(stackVerdict(rows, true)).toEqual({ tone: "running", label: "1 running · 1 finished" })
  })
})

describe("asked exits", () => {
  test("a restart somebody pressed is a stop, not a crash", () => {
    const changes = serviceChanges([
      event(2 * MIN, "kill", { signal: "SIGTERM" }),
      event(2 * MIN - SEC, "die", { exitCode: "143", level: "error" }),
      event(2 * MIN - 2 * SEC, "start"),
    ])
    expect(changes.map((c) => [c.verb, c.tone])).toEqual([
      ["started", "running"],
      ["stopped", "stopped"],
    ])
  })

  test("a crash after a kill that ended long before stays a crash", () => {
    const [crash] = serviceChanges([
      event(10 * MIN, "kill", { signal: "15" }),
      event(MIN, "die", { exitCode: "1", level: "error" }),
    ])
    expect(crash).toMatchObject({ verb: "exited 1", tone: "danger" })
  })
})

describe("the Overview's readings", () => {
  const stat = (over) => ({
    cpuPercent: 0,
    cpuReady: true,
    memUsage: 0,
    memLimit: 8 * 1024 ** 3,
    memLimited: false,
    memPercent: 0,
    ...over,
  })

  test("sums the stack and names the heaviest service on each measure", () => {
    const usage = stackUsage([
      {
        key: "api",
        state: "running",
        stat: stat({ cpuPercent: 38 }),
        trend: [1, 2, 3],
        memoryTrend: [100, 120, 110],
      },
      {
        key: "db",
        state: "running",
        stat: stat({ cpuPercent: 11, memUsage: 460, memLimited: true, memLimit: 512 }),
        container: container({ memoryLimit: 512 }),
        trend: [5, 5],
        memoryTrend: [420, 460],
      },
      { key: "search", state: "missing" },
    ])
    expect(usage).toMatchObject({ running: true, measured: true, cpu: 49, memory: 460 })
    expect(usage.busiest).toEqual({ key: "api", cpu: 38 })
    expect(usage.heaviest).toMatchObject({ key: "db", limit: 512 })
    expect(Math.round(usage.heaviest.share)).toBe(90)
    // The lines are summed with their newest points aligned.
    expect(usage.trend).toEqual([1, 7, 8])
    expect(usage.memoryTrend).toEqual([100, 540, 570])
    expect(usage.cpuReady).toBe(true)
  })

  test("a processor still settling is not counted, and nothing running says so", () => {
    const usage = stackUsage([
      { key: "web", state: "running", stat: stat({ cpuPercent: 80, cpuReady: false }) },
    ])
    expect(usage.cpu).toBe(0)
    expect(usage.cpuReady).toBe(false)
    expect(usage.busiest).toBeUndefined()
    expect(stackUsage([{ key: "web", state: "exited" }])).toMatchObject({
      running: false,
      measured: false,
      trend: [],
    })
  })
})

describe("the Overview's tables", () => {
  const svc = (key, ports, over = {}) => ({
    key,
    service: service({ name: key, ports }),
    containerId: `c-${key}`,
    ...over,
  })

  test("a port is a row a service, traced by the stack's routes", () => {
    const readings = [
      svc("web", [
        { ip: "0.0.0.0", privatePort: 80, publicPort: 80, type: "tcp" },
        { ip: "::", privatePort: 80, publicPort: 80, type: "tcp" },
      ]),
      svc("web", [{ ip: "0.0.0.0", privatePort: 80, publicPort: 80, type: "tcp" }], {
        key: "web #2",
        containerId: "c-web-2",
      }),
      svc("api", [{ ip: "127.0.0.1", privatePort: 3000, publicPort: 3000, type: "tcp" }]),
      svc("dns", [{ ip: "10.0.0.4", privatePort: 53, publicPort: 53, type: "udp" }]),
    ]
    const route = (over) => ({
      hostPort: 0,
      containerPort: 0,
      protocol: "tcp",
      reach: "proxied",
      ...over,
    })
    const ports = stackPorts(readings, [
      route({ service: "api", hostIp: "127.0.0.1", hostPort: 3000, containerPort: 3000 }),
      route({
        service: "web",
        hostIp: "0.0.0.0",
        hostPort: 80,
        containerPort: 80,
        reach: "external",
      }),
    ])
    expect(
      ports.map((p) => [p.published, p.protocol, p.service, p.containerId, p.route?.reach]),
    ).toEqual([
      ["10.0.0.4:53", "udp", "dns", "c-dns", undefined],
      ["80", "tcp", "web", "c-web", "external"],
      ["127.0.0.1:3000", "tcp", "api", "c-api", "proxied"],
    ])
  })

  test("networks are a row each with their driver, and the server's own is said apart", () => {
    const readings = [
      {
        key: "web",
        service: service({ name: "web" }),
        container: container({ networks: ["shop_default"] }),
      },
      {
        key: "web #2",
        service: service({ name: "web" }),
        container: container({ networks: ["shop_default"] }),
      },
      {
        key: "db",
        service: service({ name: "db" }),
        container: container({ networks: ["shop_default", "shop_private"] }),
      },
      {
        key: "agent",
        service: service({ name: "agent" }),
        container: container({ networks: ["host"] }),
      },
      { key: "search", service: service({ name: "search" }), container: undefined },
    ]
    const rows = stackNetworkRows(readings, "shop", [
      { name: "shop_default", driver: "bridge", internal: false },
      { name: "shop_private", driver: "bridge", internal: true },
    ])
    expect(rows).toEqual([
      {
        name: "shop_default",
        short: "default",
        services: ["db", "web"],
        driver: "bridge",
        internal: false,
      },
      {
        name: "shop_private",
        short: "private",
        services: ["db"],
        driver: "bridge",
        internal: true,
      },
    ])
    expect(hostNetworked(readings)).toEqual(["agent"])
    // Before Docker's list is read the rows stand, their driver unknown.
    expect(stackNetworkRows(readings, "shop", undefined)[0].driver).toBeUndefined()
  })
})
