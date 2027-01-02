import { describe, expect, test } from "bun:test"
import {
  agoSeconds,
  choosable,
  matchingStacks,
  publishedCount,
  serviceSegments,
  servicesWords,
  sortStacks,
  stackBucket,
  stackBulkPlan,
  stackFailureWords,
  stackLines,
  stackName,
  stackOwner,
  stackSortOf,
  STACK_SORT_WORDS,
  stateDetail,
} from "./stack-readings"

const service = (name, over = {}) => ({
  name,
  container: `${name}-id`,
  state: "running",
  status: "Up 2 hours",
  image: `${name}:latest`,
  ports: [],
  ...over,
})

const stack = (name, over = {}) => ({
  name,
  workingDir: `/srv/${name}`,
  configFiles: [`/srv/${name}/compose.yaml`],
  services: [service("api"), service("db")],
  running: 2,
  total: 2,
  managed: true,
  declared: ["api", "db"],
  containers: 2,
  deployed: true,
  orphans: [],
  state: "running",
  summary: "Running · 2/2 services",
  ...over,
})

const container = (id, over = {}) => ({ id, name: id, state: "running", ...over })
const stat = (id, cpuPercent, memUsage, over = {}) => ({ id, cpuPercent, memUsage, ...over })

describe("stackBucket", () => {
  // Every stack is counted under exactly one chip, so the chips add up to the
  // stack count and none of them double-counts a stack that is up but wrong.
  test("puts each stack in one bucket, failing first, then by what runs", () => {
    expect(stackBucket(stack("a"))).toBe("running")
    expect(stackBucket(stack("a", { state: "partial" }))).toBe("running")
    // A leftover container is not a failure: it is said on the row.
    expect(stackBucket(stack("a", { orphans: ["old"] }))).toBe("running")
    // Nor is one that crashed or fails its check: a deploy removes it.
    for (const old of [
      service("old", { state: "exited", status: "Exited (1) 1 minute ago" }),
      service("old", { health: "unhealthy" }),
    ]) {
      expect(
        stackBucket(
          stack("a", { services: [service("api"), service("db"), old], orphans: ["old"] }),
        ),
      ).toBe("running")
    }
    expect(stackBucket(stack("a", { services: [service("api", { health: "unhealthy" })] }))).toBe(
      "failing",
    )
    expect(
      stackBucket(
        stack("a", {
          services: [service("api", { state: "exited", status: "Exited (1) 1 minute ago" })],
        }),
      ),
    ).toBe("failing")
    // A 137 alone is docker stop's; the event log says when the kernel sent it.
    const killed = stack("a", {
      running: 0,
      state: "stopped",
      services: [service("api", { state: "exited", status: "Exited (137) 1 minute ago" })],
    })
    expect(stackBucket(killed)).toBe("stopped")
    expect(stackBucket(killed, new Set(["api-id"]))).toBe("failing")
    expect(stackBucket(stack("a", { running: 0, state: "stopped" }))).toBe("stopped")
    // Every job ran and is done: the row says Finished, and so does its chip.
    expect(stackBucket(stack("a", { running: 0, state: "finished" }))).toBe("finished")
    expect(
      stackBucket(
        stack("a", { running: 0, deployed: false, containers: 0, state: "not-deployed" }),
      ),
    ).toBe("undeployed")
  })
})

describe("stackLines", () => {
  test("orders stacks worst first and by name within a bucket", () => {
    const lines = stackLines(
      [
        stack("zeta"),
        stack("mail", { running: 0, state: "stopped" }),
        stack("alpha"),
        stack("wiki", { running: 0, deployed: false, state: "not-deployed" }),
        stack("monitoring", { state: "partial" }),
      ],
      [],
      {},
    )
    expect(lines.map((l) => l.stack.name)).toEqual(["alpha", "monitoring", "zeta", "mail", "wiki"])
  })

  test("orders a stack whose jobs are all done after those that are down", () => {
    const lines = stackLines(
      [
        stack("batch", { running: 0, state: "finished" }),
        stack("mail", { running: 0, state: "stopped" }),
        stack("wiki", { running: 0, deployed: false, state: "not-deployed" }),
      ],
      [],
      {},
    )
    expect(lines.map((l) => [l.stack.name, l.bucket])).toEqual([
      ["mail", "stopped"],
      ["batch", "finished"],
      ["wiki", "undeployed"],
    ])
  })

  test("a stack whose container just crashed is failing before the list is read again", () => {
    const [line] = stackLines(
      [stack("shop")],
      [container("api-id", { state: "exited", status: "Exited (1) 1 second ago" })],
      {},
    )
    expect(line.bucket).toBe("failing")
    expect(line.segments.find((s) => s.name === "api")).toEqual({
      name: "api",
      state: "failing",
      word: "exited with 1",
      up: false,
    })
  })

  // The socket moves the moment Docker does; the stack list is a poll, so a
  // container's own state wins wherever the socket has it.
  test("reads each service's state from its live container", () => {
    const [line] = stackLines(
      [stack("shop")],
      [container("api-id", { state: "exited", status: "Exited (1) 1 second ago" })],
      {},
    )
    const api = line.lines.find((l) => l.service.name === "api")
    expect(api.state).toBe("exited")
    expect(line.lines.find((l) => l.service.name === "db").state).toBe("running")
  })

  test("sums the running containers and leaves an unmeasured one out of the processor", () => {
    const [line] = stackLines([stack("shop")], [container("api-id"), container("db-id")], {
      "api-id": stat("api-id", 30, 200),
      "db-id": stat("db-id", 0, 100, { cpuReady: false }),
    })
    expect(line.cpu).toBe(30)
    expect(line.memory).toBe(300)
    expect(line.measured).toBe(true)
  })

  test("is not measured until a running container has a reading", () => {
    const [line] = stackLines([stack("shop")], [container("api-id")], {
      "api-id": stat("api-id", 0, 50, { cpuReady: false }),
    })
    expect(line.measured).toBe(false)
    expect(line.memory).toBe(50)
  })

  test("a measured zero sorts before a missing reading, even before CPU is ready", () => {
    const [empty] = stackLines([stack("api")], [container("api-id")], {})
    const [zero] = stackLines([stack("web")], [container("api-id")], {
      "api-id": stat("api-id", 0, 0, { cpuReady: false }),
    })
    expect(empty.memory).toBeUndefined()
    expect(zero.memory).toBe(0)
    for (const dir of ["asc", "desc"]) {
      const sorted = sortStacks([{ line: empty }, { line: zero }], { key: "memory", dir })
      expect(sorted[0].line).toBe(zero)
    }
  })

  test("puts what is failing above what is down, above what was never created", () => {
    const [line] = stackLines(
      [
        stack("shop", {
          services: [
            service("web"),
            service("api", { health: "unhealthy" }),
            service("worker", { state: "exited", status: "Exited (1) 2 minutes ago" }),
            service("cron", { container: "", missing: true, state: "", status: "", image: "" }),
          ],
          orphans: ["web"],
        }),
      ],
      [],
      {},
    )
    expect(line.lines.map((l) => l.service.name)).toEqual(["api", "worker", "cron", "web"])
    expect(line.lines.find((l) => l.service.name === "web").orphan).toBe(true)
    expect(line.lines.find((l) => l.service.name === "cron").key).toBe("shop/cron")
  })
})

describe("matchingStacks", () => {
  const lines = stackLines(
    [
      stack("shop", {
        services: [
          service("db", { image: "postgres:16" }),
          service("web", { image: "nginx:1.27" }),
        ],
      }),
      stack("wiki", { deployed: false, running: 0, services: [] }),
      stack("n8n", { services: [service("postgres", { image: "postgres:16" })] }),
      stack("jd-e111", { services: [service("web", { image: "registry.example/shop:2" })] }),
    ],
    [],
    {},
  )
  const owner = (line) =>
    line.stack.name === "jd-e111"
      ? { key: "deployment:111", kind: "deployment", name: "shop-stack", project: { id: 9 } }
      : { key: line.stack.name, kind: "stack", name: line.stack.name }

  test("a stack's name keeps it whole; a service or an image says which matched", () => {
    expect(matchingStacks(lines, { query: "" }).map((v) => v.line.stack.name)).toEqual(
      lines.map((l) => l.stack.name),
    )
    expect(matchingStacks(lines, { query: "Shop" }, owner).map((v) => v.line.stack.name)).toEqual([
      "jd-e111",
      "shop",
    ])
    const found = matchingStacks(lines, { query: "postgres" })
    expect(found.map((v) => [v.line.stack.name, v.matched])).toEqual([
      ["n8n", ["postgres"]],
      ["shop", ["db"]],
    ])
    // The stack keeps every service: the row is the stack, not a part of it.
    expect(found[1].line.lines).toHaveLength(2)
  })

  test("the state chip and the kind narrow before the search does", () => {
    expect(
      matchingStacks(lines, { query: "", state: "undeployed" }).map((v) => v.line.stack.name),
    ).toEqual(["wiki"])
    expect(
      matchingStacks(lines, { query: "", kind: "deployment" }, owner).map((v) => v.line.stack.name),
    ).toEqual(["jd-e111"])
    expect(
      matchingStacks(lines, { query: "", kind: "stack" }, owner).map((v) => v.line.stack.name),
    ).toEqual(["n8n", "shop", "wiki"])
    expect(matchingStacks(lines, { query: "nothing" })).toEqual([])
  })
})

describe("sortStacks", () => {
  const lines = stackLines(
    [
      stack("alpha"),
      stack("beta"),
      stack("gone", { running: 0, state: "stopped" }),
      stack("bad", { services: [service("api", { health: "unhealthy" }), service("db")] }),
    ],
    [],
    {},
  ).map((line) => ({ line }))
  const set = (name, cpu, memory) => {
    const entry = lines.find((each) => each.line.stack.name === name)
    entry.line = { ...entry.line, cpu, memory, measured: true }
  }
  set("alpha", 10, 100)
  set("beta", 80, 50)
  set("bad", 30, 300)
  const names = (rows) => rows.map((row) => row.line.stack.name)

  test("by state puts what is failing first, then by name", () => {
    expect(names(sortStacks(lines, { key: "state", dir: "asc" }))).toEqual([
      "bad",
      "alpha",
      "beta",
      "gone",
    ])
  })

  test("by a figure, heaviest first, and a stack with nothing running last either way", () => {
    expect(names(sortStacks(lines, { key: "cpu", dir: "desc" }))).toEqual([
      "beta",
      "bad",
      "alpha",
      "gone",
    ])
    expect(names(sortStacks(lines, { key: "memory", dir: "asc" }))).toEqual([
      "beta",
      "alpha",
      "bad",
      "gone",
    ])
  })

  test("by name, by what the row calls it", () => {
    const called = (line) => (line.stack.name === "gone" ? "aardvark" : line.stack.name)
    expect(names(sortStacks(lines, { key: "name", dir: "asc" }, called))[0]).toBe("gone")
  })
})

describe("stackOwner", () => {
  const deployment = { key: "deployment:111", kind: "deployment", name: "shop-stack", project: {} }
  const line = (name, ids) => ({
    stack: stack(name),
    lines: ids.map((id) => ({ container: container(id) })),
  })

  test("a deployment's project is named by its project; the dashboard's by what runs it", () => {
    const ownerFor = (c) =>
      c.id === "e111" ? deployment : { key: "x", kind: "stack", name: "x", stack: "x" }
    expect(stackOwner(line("jd-e111", ["e111"]), ownerFor, new Set())).toBe(deployment)
    expect(stackName(line("jd-e111", ["e111"]), deployment)).toBe("shop-stack")
    expect(stackOwner(line("panel", []), ownerFor, new Set(["panel"])).kind).toBe("dashboard")
    expect(stackOwner(line("wiki", []), ownerFor, new Set())).toEqual({
      key: "wiki",
      kind: "stack",
      name: "wiki",
      stack: "wiki",
    })
  })

  // Before the socket's first frame, or with the socket down, there is no
  // container to read: the stack list's own services still say it.
  test("a dashboard run under another name is the dashboard's with no containers to read", () => {
    const ownerFor = () => ({ key: "x", kind: "stack", name: "x", stack: "x" })
    const panel = {
      stack: stack("panel", {
        services: [
          service("backend", { image: "ghcr.io/justdashboard/just-dashboard-backend:0.9.22" }),
          service("caddy", { image: "caddy:2" }),
        ],
      }),
      lines: [],
    }
    expect(stackOwner(panel, ownerFor, new Set()).kind).toBe("dashboard")
    // A deployment's backend runs on the image the runtime built, not the dashboard's.
    const shop = {
      stack: stack("shop", {
        services: [service("backend", { image: "just-dashboard/deployment-7:abc" })],
      }),
      lines: [],
    }
    expect(stackOwner(shop, ownerFor, new Set()).kind).toBe("stack")
  })

  test("without the fleet, a deployment keeps its compose name", () => {
    const unnamed = { ...deployment, project: undefined, name: "jd-e111" }
    expect(stackName(line("jd-e111", ["e111"]), unnamed)).toBe("jd-e111")
  })
})

describe("stateDetail and servicesWords", () => {
  const now = Date.UTC(2026, 11, 9, 12, 0, 0)
  const started = (minutes) => new Date(now - minutes * 60_000).toISOString()

  test("names the first failing service and how many more", () => {
    const [line] = stackLines(
      [
        stack("shop", {
          services: [
            service("api", { health: "unhealthy" }),
            service("db", { state: "exited", status: "Exited (1) 1 minute ago" }),
          ],
        }),
      ],
      [],
      {},
    )
    expect(stateDetail(line, now)).toEqual({
      words: "api failing its check · 1 more",
      tone: "danger",
    })
  })

  test("says how long it has been whole, by its youngest container", () => {
    const [line] = stackLines(
      [stack("shop")],
      [
        container("api-id", { startedAt: started(26), uptimeSeconds: 0 }),
        container("db-id", { startedAt: started(600), uptimeSeconds: 0 }),
      ],
      {},
    )
    expect(stateDetail(line, now)).toEqual({ words: "up 26m" })
    expect(servicesWords(line)).toBe("2 of 2 up")
  })

  test("which part is down, when it stopped, and that it never ran", () => {
    const [partial] = stackLines(
      [
        stack("shop", {
          services: [
            service("api"),
            service("db", { state: "exited", status: "Exited (0) 2 hours ago" }),
          ],
        }),
      ],
      [],
      {},
    )
    expect(stateDetail(partial, now)).toEqual({ words: "db is down" })
    const [stopped] = stackLines(
      [
        stack("mail", {
          running: 0,
          services: [service("mail", { state: "exited", status: "Exited (0) 2 days ago" })],
        }),
      ],
      [container("mail-id", { state: "exited", status: "Exited (0) 2 days ago" })],
      {},
    )
    expect(stateDetail(stopped, now).words).toMatch(/^stopped 2 days? ago$/)
    const [never] = stackLines(
      [stack("wiki", { running: 0, deployed: false, services: [], declared: ["db", "wiki"] })],
      [],
      {},
    )
    expect(stateDetail(never, now)).toEqual({ words: "never deployed" })
    expect(servicesWords(never)).toBe("2 services defined")
  })

  test("a stopped stack says when the last of it stopped, not the first named", () => {
    const [stopped] = stackLines(
      [
        stack("mail", {
          running: 0,
          state: "stopped",
          services: [
            service("api", { state: "exited", status: "Exited (0) 3 days ago" }),
            service("db", { state: "exited", status: "Exited (0) About an hour ago" }),
          ],
        }),
      ],
      [
        container("api-id", { state: "exited", status: "Exited (0) 3 days ago" }),
        container("db-id", { state: "exited", status: "Exited (0) About an hour ago" }),
      ],
      {},
    )
    expect(stateDetail(stopped, now)).toEqual({ words: "stopped an hour ago" })
  })

  test("a stack with no time to say when it stopped or finished says nothing under its state", () => {
    // The state word above already says "Stopped" or "Finished"; a line
    // under it that says the same word again is not a reading.
    const job = { state: "exited", status: "Exited (0)", finished: true }
    const [stopped, done] = stackLines(
      [
        stack("mail", {
          running: 0,
          state: "stopped",
          services: [service("mail", { state: "exited", status: "Exited (0)" })],
        }),
        stack("seed", {
          services: [service("migrate", job)],
          declared: ["migrate"],
          running: 0,
          state: "finished",
        }),
      ],
      [
        container("mail-id", { state: "exited", status: "Exited (0)" }),
        container("migrate-id", { state: "exited", status: "Exited (0)" }),
      ],
      {},
    )
    expect(stateDetail(stopped, now)).toBeUndefined()
    expect(stateDetail(done, now)).toBeUndefined()
  })

  test("a job that ran and is done is not what is down, and a stack of them finished", () => {
    const job = { state: "exited", status: "Exited (0) 4 minutes ago", finished: true }
    const [running] = stackLines(
      [
        stack("shop", {
          services: [service("api"), service("migrate", job)],
          declared: ["api", "migrate"],
          running: 1,
        }),
      ],
      [container("api-id", { startedAt: started(26), uptimeSeconds: 0 })],
      {},
    )
    expect(stateDetail(running, now)).toEqual({ words: "up 26m" })
    expect(servicesWords(running)).toBe("1 of 2 up · 1 finished")
    expect(running.bucket).toBe("running")
    const [done] = stackLines(
      [
        stack("seed", {
          services: [service("migrate", job)],
          declared: ["migrate"],
          running: 0,
          state: "finished",
        }),
      ],
      [container("migrate-id", { state: "exited", status: "Exited (0) 4 minutes ago" })],
      {},
    )
    expect(stateDetail(done, now)).toEqual({ words: "finished 4 minutes ago" })
    expect(servicesWords(done)).toBe("0 of 1 up · 1 finished")
  })

  test("a leftover container is neither what is failing nor what is down", () => {
    const [line] = stackLines(
      [
        stack("shop", {
          services: [
            service("api"),
            service("db"),
            service("old", { state: "exited", status: "Exited (1) 1 minute ago" }),
          ],
          orphans: ["old"],
        }),
      ],
      [],
      {},
    )
    expect(line.bucket).toBe("running")
    expect(stateDetail(line, now)).toBeUndefined()
    expect(servicesWords(line)).toBe("2 of 2 up")
  })
})

describe("agoSeconds", () => {
  test("reads Docker's words for how long ago", () => {
    expect(agoSeconds("less than a second ago")).toBe(0)
    expect(agoSeconds("12 seconds ago")).toBe(12)
    expect(agoSeconds("a minute ago")).toBe(60)
    expect(agoSeconds("an hour ago")).toBe(3600)
    expect(agoSeconds("2 days ago")).toBe(172_800)
    expect(agoSeconds("3 weeks ago")).toBe(3 * 604_800)
    expect(agoSeconds("whenever")).toBe(Infinity)
  })
})

describe("publishedCount", () => {
  test("counts a port Docker lists for 0.0.0.0 and for :: once, and only what runs", () => {
    const port = (ip, publicPort) => ({ ip, privatePort: 80, publicPort, type: "tcp" })
    const lines = stackLines(
      [
        stack("shop", {
          services: [
            service("web", {
              ports: [port("0.0.0.0", 8080), port("::", 8080), { privatePort: 9 }],
            }),
            service("db", { ports: [port("127.0.0.1", 5432)] }),
            service("job", {
              state: "exited",
              status: "Exited (0) 1 minute ago",
              ports: [port("0.0.0.0", 9000)],
            }),
          ],
        }),
      ],
      [],
      {},
    )
    expect(publishedCount(lines)).toBe(2)
  })
})

describe("stackSortOf", () => {
  test("keeps an order the list knows, and reads any other as the default", () => {
    expect(stackSortOf({ key: "cpu", dir: "desc" })).toEqual({ key: "cpu", dir: "desc" })
    for (const stored of [
      undefined,
      null,
      "cpu",
      { key: "services", dir: "asc" },
      { key: "toString", dir: "asc" },
      { key: "cpu", dir: "up" },
    ]) {
      expect(stackSortOf(stored)).toEqual({ key: "state", dir: "asc" })
    }
  })

  test("says each order and its direction in words", () => {
    expect(STACK_SORT_WORDS.state.asc).toBe("failing first")
    expect(STACK_SORT_WORDS.state.desc).toBe("failing last")
  })
})

describe("stackBulkPlan", () => {
  const rows = stackLines(
    [
      stack("up"),
      stack("down", { running: 0, state: "stopped" }),
      stack("new", { running: 0, deployed: false, state: "not-deployed", services: [] }),
      stack("ro", { managed: false, running: 0, state: "stopped" }),
      stack("panel"),
      // Every job of it ran and is done: Deploy would only run them again.
      stack("seed", { running: 0, state: "finished" }),
    ],
    [],
    {},
  ).map((line) => ({
    line,
    owner:
      line.stack.name === "panel"
        ? { kind: "dashboard", key: "just-dashboard", name: "Just Dashboard" }
        : { kind: "stack", key: line.stack.name, name: line.stack.name },
  }))
  const reach = (action) => stackBulkPlan(rows, action).map((row) => row.line.stack.name)

  test("Deploy reaches what is not wholly up; Restart and Stop what runs", () => {
    expect(reach("up")).toEqual(["down", "new"])
    expect(reach("restart")).toEqual(["up"])
    expect(reach("stop")).toEqual(["up"])
  })

  test("never a stack with no compose file here, nor the dashboard's own", () => {
    expect(
      rows.filter((row) => !choosable(row.line, row.owner)).map((r) => r.line.stack.name),
    ).toEqual(["panel", "ro"])
  })

  test("a run that did not all go through names what failed and why", () => {
    expect(stackFailureWords("up", [{ name: "shop", reason: "compose failed" }], 2)).toEqual({
      title: "Could not deploy shop (2 deployed)",
      description: "compose failed",
    })
    expect(
      stackFailureWords(
        "stop",
        [
          { name: "a", reason: "x" },
          { name: "b", reason: "y" },
        ],
        0,
      ),
    ).toEqual({ title: "Could not stop a and b", description: "" })
  })
})

describe("serviceSegments", () => {
  const stack = (services, declared) => ({ services, declared })
  const exited = (name, code) =>
    service(name, { state: "exited", status: `Exited (${code}) 5 minutes ago` })

  test("reads an exit as the container cards and Activity do", () => {
    const segments = serviceSegments(
      stack([exited("web", 137), exited("job", 0), exited("api", 1), exited("db", 143)]),
    )
    expect(segments.map((s) => [s.name, s.state])).toEqual([
      // docker stop's SIGKILL after its timeout is a stop, not a crash.
      ["web", "stopped"],
      ["job", "stopped"],
      ["api", "failing"],
      ["db", "stopped"],
    ])
  })

  test("a job the server settled as finished is done, until its container says otherwise", () => {
    const done = { finished: true }
    const [job, rerun, failed] = serviceSegments(
      stack([
        { ...exited("job", 0), ...done },
        { ...service("rerun"), ...done },
        { ...exited("failed", 1), ...done },
      ]),
    )
    expect(job).toEqual({ name: "job", state: "finished", word: "finished", up: false })
    // The socket's state is newer than the list's settling.
    expect(rerun.state).toBe("running")
    expect(failed.state).toBe("failing")
  })

  test("a 137 the kernel sent for memory is red, by what the event log knows", () => {
    const [worker] = serviceSegments(stack([exited("worker", 137)]), new Set(["worker-id"]))
    expect(worker).toEqual({
      name: "worker",
      state: "failing",
      word: "killed for memory",
      up: false,
    })
  })

  // A scaled service is one segment, read as its page reads it
  // (`stackVerdict`): by the replica that says the most, and up while any
  // replica is, whichever of them the list sent last.
  test("reads a scaled service by the replica that says the most, in any order", () => {
    const replica = (n, over) => service("web", { container: `web-${n}`, ...over })
    const finished = (n) =>
      replica(n, { ...exited("web", 0), container: `web-${n}`, finished: true })
    const stopped = (n) => replica(n, { ...exited("web", 0), container: `web-${n}` })
    const crashed = (n) => replica(n, { ...exited("web", 1), container: `web-${n}` })
    const running = (n) => replica(n, {})
    const read = (...replicas) => {
      const one = serviceSegments(stack(replicas, ["web"]))
      const other = serviceSegments(stack([...replicas].reverse(), ["web"]))
      expect(one).toEqual(other)
      expect(one).toHaveLength(1)
      return one[0]
    }
    // One finished and one stopped: stopped, as the page's verdict says.
    expect(read(finished(1), stopped(2))).toMatchObject({ state: "stopped", up: false })
    expect(read(finished(1), finished(2))).toMatchObject({ state: "finished", up: false })
    // One up and one done: running, and up.
    expect(read(running(1), finished(2))).toMatchObject({ state: "running", up: true })
    // One crashed beside one up: failing, and still up, as its page counts it.
    expect(read(running(1), crashed(2))).toMatchObject({ state: "failing", up: true })
    expect(read(stopped(1), running(2), crashed(3))).toMatchObject({ state: "failing", up: true })
  })

  test("counts a scaled service up while any replica is, and finished only when all are", () => {
    const line = (services) => ({
      stack: { name: "shop", services, declared: ["web", "job"], deployed: true, orphans: [] },
      segments: serviceSegments(stack(services, ["web", "job"])),
    })
    const web = (n, over = {}) => service("web", { container: `web-${n}`, ...over })
    const job = (n, over = {}) =>
      service("job", {
        container: `job-${n}`,
        state: "exited",
        status: "Exited (0) 5 minutes ago",
        ...over,
      })
    const mixed = line([
      web(1),
      web(2, { state: "exited", status: "Exited (1) 1 minute ago" }),
      job(1, { finished: true }),
      job(2),
    ])
    expect(servicesWords(mixed)).toBe("1 of 2 up")
    const done = line([web(1), web(2), job(1, { finished: true }), job(2, { finished: true })])
    expect(servicesWords(done)).toBe("1 of 2 up · 1 finished")
  })

  test("declared and not created, running, starting and unhealthy", () => {
    const segments = serviceSegments(
      stack(
        [
          service("web"),
          service("api", { health: "starting" }),
          service("kuma", { health: "unhealthy" }),
          service("loop", { state: "restarting" }),
        ],
        ["web", "api", "kuma", "loop", "cache"],
      ),
    )
    expect(segments.map((s) => [s.name, s.state, s.word])).toEqual([
      ["web", "running", "running"],
      ["api", "starting", "starting"],
      ["kuma", "failing", "failing its check"],
      ["loop", "failing", "restarting"],
      ["cache", "missing", "not created"],
    ])
  })
})
