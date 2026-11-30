import { describe, expect, test } from "bun:test"
import {
  bulkPlan,
  byEnvironment,
  containerBucket,
  deploymentOf,
  groupByOwner,
  ownerKey,
  ownerOf,
  ownersOf,
  containerWord,
  exitCodeOf,
  matchingContainers,
  STANDALONE,
  exitedWhen,
  networkRates,
  oomKilledIds,
  recentEntries,
  restartLoops,
  sortContainers,
} from "./containers"
import { exitWords } from "./words"

const container = (over) => ({
  id: "a".repeat(64),
  name: "web",
  image: "nginx:alpine",
  state: "running",
  status: "Up 2 hours",
  uptimeSeconds: 7200,
  inspected: true,
  ...over,
})

const NOW = Date.UTC(2026, 9, 8, 12, 0, 0)
const at = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString()
const event = (secondsAgo, action, over = {}) => ({
  time: at(secondsAgo),
  type: "container",
  action,
  name: "db",
  id: "d".repeat(64),
  message: "",
  level: "notice",
  source: "docker",
  ...over,
})

describe("exitCodeOf and exitedWhen", () => {
  test("read Docker's status sentence", () => {
    expect(exitCodeOf({ status: "Exited (137) 2 hours ago" })).toBe(137)
    expect(exitCodeOf({ status: "Restarting (1) 8 seconds ago" })).toBe(1)
    expect(exitCodeOf({ status: "Up 2 hours" })).toBeUndefined()
    expect(exitedWhen({ status: "Exited (0) 5 hours ago" })).toBe("5 hours ago")
    expect(exitedWhen({ status: "Exited (0) About a minute ago" })).toBe("a minute ago")
    expect(exitedWhen({ status: "Created" })).toBeUndefined()
  })
})

describe("containerBucket", () => {
  test("a failing health check is as failing as a restart loop", () => {
    expect(containerBucket(container({ health: "unhealthy" }))).toBe("failing")
    expect(containerBucket(container({ state: "restarting" }))).toBe("failing")
    expect(containerBucket(container({ state: "dead" }))).toBe("failing")
  })

  test("a deliberate stop is stopped and a crash is failing", () => {
    const exited = (code) => container({ state: "exited", status: `Exited (${code}) 1 hour ago` })
    expect(containerBucket(exited(0))).toBe("stopped")
    expect(containerBucket(exited(143))).toBe("stopped")
    // `docker stop` past its timeout leaves 137 as well, so only the event
    // log can call it a memory kill.
    expect(containerBucket(exited(137))).toBe("stopped")
    expect(containerBucket(exited(137), true)).toBe("failing")
    expect(containerBucket(exited(1))).toBe("failing")
  })

  test("a health check still starting is starting, and the rest keep their state", () => {
    expect(containerBucket(container({ health: "starting" }))).toBe("starting")
    expect(containerBucket(container({ health: "healthy" }))).toBe("running")
    expect(containerBucket(container({ state: "paused" }))).toBe("paused")
    expect(containerBucket(container({ state: "created", status: "Created" }))).toBe("stopped")
  })
})

describe("containerWord and exitWords", () => {
  test("name what exited means", () => {
    const exited = (code) => container({ state: "exited", status: `Exited (${code}) 1 hour ago` })
    expect(containerWord(exited(0))).toBe("Stopped")
    expect(containerWord(exited(1))).toBe("Crashed")
    expect(containerWord(exited(137), true)).toBe("Out of memory")
    expect(containerWord(container({ health: "unhealthy" }))).toBe("Unhealthy")
    expect(containerWord(container({ state: "created" }))).toBe("Never started")
    expect(exitWords(137)).toBe("killed")
    expect(exitWords(137, true)).toBe("killed for memory")
    expect(exitWords(143)).toBe("stopped")
    expect(exitWords(2)).toBe("exit 2")
    expect(exitWords(undefined)).toBeUndefined()
  })
})

describe("sortContainers", () => {
  const rows = [
    container({ id: "1", name: "web" }),
    container({ id: "2", name: "api", state: "exited", status: "Exited (0) 1 hour ago" }),
    container({ id: "3", name: "worker", state: "restarting", status: "Restarting (1) now" }),
    container({ id: "4", name: "db" }),
  ]
  const stats = {
    1: { cpuPercent: 3, memUsage: 300 },
    4: { cpuPercent: 40, memUsage: 100 },
    // A first frame has no interval to measure CPU over.
    3: { cpuPercent: 0, cpuReady: false, memUsage: 50 },
  }
  const names = (list) => list.map((c) => c.name)
  const bucket = (c) => containerBucket(c)

  test("by state puts failing first, then by name", () => {
    expect(names(sortContainers(rows, { key: "state", dir: "asc" }, stats, bucket))).toEqual([
      "worker",
      "db",
      "web",
      "api",
    ])
  })

  test("by a figure puts a container with no reading last in either direction", () => {
    const desc = sortContainers(rows, { key: "cpu", dir: "desc" }, stats, bucket)
    expect(names(desc)).toEqual(["db", "web", "api", "worker"])
    const asc = sortContainers(rows, { key: "cpu", dir: "asc" }, stats, bucket)
    expect(names(asc)).toEqual(["web", "db", "api", "worker"])
    const memory = sortContainers(rows, { key: "memory", dir: "desc" }, stats, bucket)
    expect(names(memory)).toEqual(["web", "db", "worker", "api"])
  })
})

describe("networkRates", () => {
  const frame = (secondsAgo, rx, tx, over = {}) => ({
    id: "a",
    ts: at(secondsAgo),
    netRx: rx,
    netTx: tx,
    ...over,
  })

  test("is the difference of two frames over the time between them", () => {
    const rates = networkRates({ a: frame(4, 1000, 500) }, [frame(2, 5000, 1500)])
    expect(rates.a).toEqual({ rx: 2000, tx: 500 })
  })

  test("says nothing for a restart, a first frame or the host's network", () => {
    expect(networkRates({ a: frame(4, 9000, 500) }, [frame(2, 10, 20)]).a).toBeUndefined()
    expect(networkRates({}, [frame(2, 10, 20)]).a).toBeUndefined()
    const host = frame(2, 5000, 1500, { networkAvailable: false })
    expect(networkRates({ a: frame(4, 1000, 500) }, [host]).a).toBeUndefined()
  })
})

describe("recentEntries and oomKilledIds", () => {
  test("drops the daemon answering questions and keeps what happened", () => {
    const entries = recentEntries([
      event(30, "exec_start: sh"),
      event(20, "kill"),
      event(19, "die", { exitCode: "143" }),
      event(10, "start"),
    ])
    expect(entries.map((e) => e.event.action)).toEqual(["start", "die"])
  })

  test("keeps a healthy verdict only after an unhealthy one", () => {
    const entries = recentEntries([
      event(40, "health_status: healthy"),
      event(30, "health_status: unhealthy"),
      event(20, "health_status: healthy"),
    ])
    expect(entries.map((e) => e.event.action)).toEqual([
      "health_status: healthy",
      "health_status: unhealthy",
    ])
  })

  test("an exit the OOM killer caused marks the container until it starts again", () => {
    const killed = recentEntries([event(60, "oom"), event(60, "die", { exitCode: "137" })])
    expect(killed).toHaveLength(1)
    expect(oomKilledIds(killed).has("d".repeat(64))).toBe(true)

    const back = recentEntries([
      event(60, "oom"),
      event(60, "die", { exitCode: "137" }),
      event(5, "start"),
    ])
    expect(oomKilledIds(back).size).toBe(0)
  })

  test("a restart loop is one entry", () => {
    const loop = recentEntries(
      [0, 1, 2].flatMap((i) => [
        event(300 - i * 60, "die", { exitCode: "1" }),
        event(299 - i * 60, "start"),
      ]),
    )
    expect(loop).toHaveLength(1)
    expect(loop[0].kind).toBe("loop")
    expect(loop[0].times).toBe(3)
  })
})

describe("matchingContainers", () => {
  const rows = [
    container({ id: "1", name: "shop-web", image: "nginx:alpine", composeStack: "shop" }),
    container({
      id: "2",
      name: "shop-worker",
      image: "node:22",
      composeStack: "shop",
      state: "exited",
      status: "Exited (1) 2 minutes ago",
    }),
    container({ id: "3", name: "portainer", image: "portainer/portainer-ce:2" }),
  ]
  const bucketOf = (c) => containerBucket(c)
  const names = (filter) => matchingContainers(rows, filter, bucketOf).map((c) => c.name)

  test("no filter is every container", () => {
    expect(names({ query: "", state: "", stack: "" })).toEqual([
      "shop-web",
      "shop-worker",
      "portainer",
    ])
  })

  test("the search reads the name, the image and the stack", () => {
    expect(names({ query: " NGINX ", state: "", stack: "" })).toEqual(["shop-web"])
    expect(names({ query: "shop", state: "", stack: "" })).toEqual(["shop-web", "shop-worker"])
  })

  test("the state and stack chips narrow together, and standalone is a stack of its own", () => {
    expect(names({ query: "", state: "failing", stack: "shop" })).toEqual(["shop-worker"])
    expect(names({ query: "", state: "", stack: STANDALONE })).toEqual(["portainer"])
    expect(names({ query: "", state: "failing", stack: STANDALONE })).toEqual([])
  })
})

describe("owners", () => {
  const deployed = (environment, over = {}) =>
    container({
      labels: {
        "io.just-dashboard.managed": "true",
        "io.just-dashboard.environment-id": String(environment),
        "io.just-dashboard.release-number": "7",
      },
      ...over,
    })
  const fleet = new Map([[10, { id: 10, name: "status-page", environmentId: 110 }]])
  const environments = byEnvironment(fleet)

  test("a deployment's container is the deployment's, by its environment", () => {
    expect(deploymentOf(deployed(110))).toEqual({ environment: 110, release: 7 })
    expect(ownerKey(deployed(110))).toBe("deployment:110")
    // A compose deployment's services are the deployment's too, not their compose project's.
    expect(ownerKey(deployed(111, { composeStack: "jd-e111" }))).toBe("deployment:111")
    const owner = ownerOf(deployed(110), environments)
    expect(owner).toMatchObject({ kind: "deployment", name: "status-page", environment: 110 })
    expect(owner.project.id).toBe(10)
  })

  test("labels without the managed mark, or a broken environment, are no deployment", () => {
    expect(deploymentOf(container({ labels: { "io.just-dashboard.environment-id": "3" } }))).toBe(
      undefined,
    )
    expect(
      deploymentOf(
        container({
          labels: {
            "io.just-dashboard.managed": "true",
            "io.just-dashboard.environment-id": "x",
          },
        }),
      ),
    ).toBe(undefined)
  })

  test("a deployment the fleet does not list keeps its compose name or says its environment", () => {
    expect(ownerOf(deployed(300, { composeStack: "jd-e300" }), environments).name).toBe("jd-e300")
    expect(ownerOf(deployed(300), environments).name).toBe("Environment 300")
  })

  test("the dashboard, a compose project and the rest", () => {
    const none = new Map()
    expect(ownerOf(container({ composeStack: "just-dashboard" }), none)).toMatchObject({
      kind: "dashboard",
      name: "Just Dashboard",
    })
    expect(ownerOf(container({ composeStack: "shop" }), none)).toMatchObject({
      kind: "stack",
      key: "shop",
    })
    expect(ownerOf(container({}), none)).toMatchObject({ kind: "standalone", key: STANDALONE })
  })

  test("owners list deployments, then compose projects, the dashboard, and the rest, by name", () => {
    const rows = [
      container({ id: "1", name: "solo" }),
      container({ id: "2", composeStack: "zeta" }),
      container({ id: "3", composeStack: "just-dashboard" }),
      deployed(110, { id: "4" }),
      container({ id: "5", composeStack: "alpha" }),
      container({ id: "6", composeStack: "alpha" }),
    ]
    const owner = (c) => ownerOf(c, environments)
    expect(ownersOf(rows, owner).map((o) => [o.owner.name, o.count])).toEqual([
      ["status-page", 1],
      ["alpha", 2],
      ["zeta", 1],
      ["Just Dashboard", 1],
      ["Standalone", 1],
    ])
    // A group keeps the order its rows were given in.
    const groups = groupByOwner([rows[5], rows[0], rows[4]], owner)
    expect(groups.map((g) => [g.owner.name, g.rows.map((c) => c.id)])).toEqual([
      ["alpha", ["6", "5"]],
      ["Standalone", ["1"]],
    ])
  })

  test("a project's name finds its containers, and its key narrows to them", () => {
    const rows = [deployed(110, { id: "4", name: "jd-e110-r7" }), container({ id: "5" })]
    const nameOf = (c) => ownerOf(c, environments).name
    const bucketOf = (c) => containerBucket(c)
    const find = (filter) => matchingContainers(rows, filter, bucketOf, nameOf).map((c) => c.id)
    expect(find({ query: "status", state: "", stack: "" })).toEqual(["4"])
    expect(find({ query: "", state: "", stack: "deployment:110" })).toEqual(["4"])
  })
})

describe("bulkPlan", () => {
  const rows = [
    container({ id: "up" }),
    container({ id: "down", state: "exited", status: "Exited (0) 1 hour ago" }),
    container({ id: "paused", state: "paused" }),
    container({ id: "self", composeStack: "just-dashboard" }),
  ]
  const plan = (action) => {
    const { apply, own } = bulkPlan(rows, action)
    return [apply.map((c) => c.id), own.map((c) => c.id)]
  }

  test("start takes what is stopped; stop and restart what runs", () => {
    expect(plan("start")).toEqual([["down"], []])
    expect(plan("stop")).toEqual([["up"], ["self"]])
    expect(plan("restart")).toEqual([["up"], ["self"]])
  })

  // A select-all must not take down the page doing the stopping.
  test("the dashboard's own containers are never in a bulk stop or remove", () => {
    expect(plan("remove")).toEqual([["up", "down", "paused"], ["self"]])
  })
})

test("restartLoops words a container's latest loop by its id", () => {
  const web = { id: "w".repeat(64), name: "web" }
  const entries = recentEntries(
    [0, 1, 2, 3].flatMap((i) => [
      event(300 - i * 30, "die", { ...web, exitCode: "1" }),
      event(299 - i * 30, "start", web),
    ]),
  )
  const loops = restartLoops(entries)
  expect(loops.get(web.id)).toMatch(/^restarted ×4 in \d+ (s|min) · exit 1$/)
  expect(restartLoops(recentEntries([event(60, "start", web)])).size).toBe(0)
})
