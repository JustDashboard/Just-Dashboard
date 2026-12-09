import { describe, expect, test } from "bun:test"
import {
  choosable,
  matchingStacks,
  serviceSegments,
  servicesWords,
  sortStacks,
  stackBucket,
  stackBulkPlan,
  stackFailureWords,
  stackLines,
  stackName,
  stackOwner,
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
})

describe("stackBulkPlan", () => {
  const rows = stackLines(
    [
      stack("up"),
      stack("down", { running: 0, state: "stopped" }),
      stack("new", { running: 0, deployed: false, state: "not-deployed", services: [] }),
      stack("ro", { managed: false, running: 0, state: "stopped" }),
      stack("panel"),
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

  test("a 137 the kernel sent for memory is red, by what the event log knows", () => {
    const [worker] = serviceSegments(stack([exited("worker", 137)]), new Set(["worker-id"]))
    expect(worker).toEqual({ name: "worker", state: "failing", word: "killed for memory" })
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
