import { describe, expect, test } from "bun:test"
import {
  bulkFailureWords,
  bulkPlan,
  byEnvironment,
  containerBucket,
  dashboardProjects,
  deploymentAdvice,
  deploymentOf,
  groupByOwner,
  isDashboardStack,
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
  skippedWords,
  skippingVerbs,
  someNames,
  sortContainers,
  unnamedEnvironments,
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
    expect(exitedWhen({ status: "Exited (0) About an hour ago" })).toBe("an hour ago")
    // Docker's words open its sentence; inside ours they are lower case.
    expect(exitedWhen({ status: "Exited (1) Less than a second ago" })).toBe(
      "less than a second ago",
    )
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
    // Docker's flag on the listing reaches them through `oomKilledIds`, the
    // one rule, which lets the event log's word win where it has the exit.
    expect(containerBucket({ ...exited(137), oomKilled: true })).toBe("stopped")
    expect(containerWord({ ...exited(137), oomKilled: true }, true)).toBe("Out of memory")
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
  // A restart of the dashboard empties the log; Docker still knows.
  test("takes Docker's verdict off the listing where the log has none", () => {
    const killed = container({ id: "k", state: "exited", oomKilled: true })
    const stopped = container({ id: "s", state: "exited" })
    const running = container({ id: "r", oomKilled: true })
    expect([...oomKilledIds([], [killed, stopped, running])]).toEqual(["k"])
    // And the log's own kills beside them.
    const fromLog = recentEntries([event(12, "oom"), event(12, "die", { exitCode: "137" })])
    expect(oomKilledIds(fromLog, [killed]).has("d".repeat(64))).toBe(true)
    expect(oomKilledIds(fromLog, [killed]).has("k")).toBe(true)
  })

  // Docker's flag is any process the kernel killed in the run: a worker
  // killed an hour before, then `docker stop`'s SIGKILL, is a 137 it marks.
  test("the log's word wins where it holds the exit", () => {
    const id = "d".repeat(64)
    const stopped = container({
      id,
      state: "exited",
      status: "Exited (137) 1 minute ago",
      oomKilled: true,
    })
    const entries = recentEntries([
      event(3600, "oom"),
      event(70, "kill", { signal: "15" }),
      event(60, "die", { exitCode: "137" }),
    ])
    expect(oomKilledIds(entries, [stopped]).has(id)).toBe(false)
    // A log that never saw the exit leaves it to Docker.
    expect(oomKilledIds(recentEntries([event(3600, "oom")]), [stopped]).has(id)).toBe(true)
  })

  // The Stacks page polls its log every fifteen seconds and its listing
  // comes every two: a start as the log's latest word beside an exited
  // container is an exit the log has not seen yet.
  test("a start the listing has seen past leaves the exit to Docker", () => {
    const id = "d".repeat(64)
    const killed = container({
      id,
      state: "exited",
      status: "Exited (137) 2 seconds ago",
      oomKilled: true,
    })
    const behind = recentEntries([event(600, "die", { exitCode: "0" }), event(300, "start")])
    expect(oomKilledIds(behind, [killed]).has(id)).toBe(true)
    // Running, as the log says: nothing to answer.
    expect(oomKilledIds(behind, [{ ...killed, state: "running" }]).has(id)).toBe(false)
  })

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
      name: `jd-e${environment}-r7`,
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

  test("a label an image could carry is not taken without the name the runtime gives", () => {
    // The labels of a third-party image, inherited by a container named anything.
    expect(deploymentOf(deployed(110, { name: "status-clone" }))).toBe(undefined)
    expect(ownerKey(deployed(110, { name: "status-clone" }))).toBe(STANDALONE)
    // Another environment's name is not this one's.
    expect(deploymentOf(deployed(110, { name: "jd-e1100-r7" }))).toBe(undefined)
    // A compose deployment's services, a release task and a preview's database are.
    expect(deploymentOf(deployed(111, { name: "x", composeStack: "jd-e111" }))?.environment).toBe(
      111,
    )
    expect(deploymentOf(deployed(110, { name: "jd-e110-run4-task1" }))?.environment).toBe(110)
    expect(deploymentOf(deployed(112, { name: "jd-preview-e112-branch3-db" }))?.environment).toBe(
      112,
    )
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
    const preview = (environment) =>
      deployed(environment, {
        labels: { ...deployed(environment).labels, "io.just-dashboard.preview": "true" },
      })
    expect(
      unnamedEnvironments(
        [deployed(300), deployed(110), preview(301), deployed(300), container({})],
        environments,
      ),
    ).toEqual([
      { id: 300, preview: false },
      { id: 301, preview: true },
    ])
    // A preview says so on its owner, which is closed from its pull request.
    expect(ownerOf(preview(301), environments).preview).toBe(true)
    expect(ownerOf(deployed(300), environments).preview).toBeUndefined()
  })

  test("staging and a preview are named by their project and which one they are", () => {
    const project = fleet.get(10)
    const others = new Map([
      [120, { project, name: "Staging" }],
      [121, { project, name: "preview #12" }],
    ])
    const staging = ownerOf(deployed(120), environments, { others })
    expect(staging).toMatchObject({ kind: "deployment", name: "status-page · Staging" })
    expect(staging.project.id).toBe(10)
    expect(ownerOf(deployed(121), environments, { others }).name).toBe("status-page · preview #12")
    // Its own key, so production and staging are two groups.
    expect(staging.key).toBe("deployment:120")
  })

  test("the dashboard is whatever project its backend runs in", () => {
    const self = [
      container({
        id: "b",
        image: "just-dashboard-backend:latest",
        composeStack: "jd-prod",
        composeService: "backend",
      }),
      container({ id: "f", image: "just-dashboard-frontend:latest", composeStack: "jd-prod" }),
      // A service named backend on somebody else's image is not it.
      container({ id: "x", image: "acme/api:2", composeStack: "acme", composeService: "backend" }),
      // The compose labels stand in where the listing gave no service.
      container({
        id: "s",
        image: "ghcr.io/acme/just-dashboard-backend:0.9",
        labels: {
          "com.docker.compose.project": "second",
          "com.docker.compose.service": "backend",
        },
      }),
    ]
    const own = dashboardProjects(self)
    expect([...own].sort()).toEqual(["jd-prod", "just-dashboard", "second"])
    // A deployment's own `backend` service runs an image the runtime tagged
    // `just-dashboard/deployment-…`: it is that deployment's, not the dashboard's.
    const shop = container({
      id: "d",
      name: "jd-e111-backend-1",
      image: "just-dashboard/deployment-111:run-5-backend",
      composeStack: "jd-e111",
      composeService: "backend",
      labels: { "io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": "111" },
    })
    expect(dashboardProjects([shop]).has("jd-e111")).toBe(false)
    // Nor is an image that only mentions the name.
    const fork = container({
      image: "acme/just-dashboard-fork:1",
      composeStack: "fork",
      composeService: "backend",
    })
    expect(dashboardProjects([fork]).has("fork")).toBe(false)
    expect(bulkPlan([shop], "stop", dashboardProjects([shop])).apply.map((c) => c.id)).toEqual([
      "d",
    ])
    // The shipped compose file's label says it whatever the project and the
    // image are called: between a pull and the recreate the backend's image
    // reads as a digest.
    const pulled = container({
      image: "sha256:5f1c2b9d8e7a",
      composeStack: "jd-blue",
      composeService: "backend",
      labels: { "io.just-dashboard.role": "dashboard" },
    })
    const caddy = container({
      image: "caddy:2-alpine",
      composeStack: "jd-green",
      composeService: "proxy",
      labels: { "io.just-dashboard.role": "dashboard" },
    })
    expect([...dashboardProjects([pulled, caddy])].sort()).toEqual([
      "jd-blue",
      "jd-green",
      "just-dashboard",
    ])
    // An image's own LABEL reaches its containers: on a deployment's it proves nothing.
    const forged = { ...shop, labels: { ...shop.labels, "io.just-dashboard.role": "dashboard" } }
    expect(dashboardProjects([forged]).has("jd-e111")).toBe(false)
    expect(isDashboardStack("jd-blue", [pulled])).toBe(true)
    expect(isDashboardStack("just-dashboard", [])).toBe(true)
    expect(isDashboardStack("acme", [self[2]])).toBe(false)
    expect(ownerOf(self[1], new Map(), { own })).toMatchObject({ kind: "dashboard" })
    expect(ownerOf(self[2], new Map(), { own })).toMatchObject({ kind: "stack", name: "acme" })
    const plan = bulkPlan(self.slice(0, 3), "stop", own)
    expect(plan.apply.map((c) => c.id)).toEqual(["x"])
    expect(plan.own.map((c) => c.id)).toEqual(["b", "f"])
  })

  test("the server's word names a dashboard nothing listed says is one", () => {
    // Known to the server by the data directory its backend mounts: no role
    // label, an image of its own name, a project of another name.
    const panel = [
      container({
        id: "p1",
        image: "registry.example.com/ops/panel:3",
        composeStack: "ops-panel",
        composeService: "backend",
        own: true,
      }),
      container({ id: "p2", image: "registry.example.com/ops/web:3", composeStack: "ops-panel" }),
    ]
    const shop = container({ id: "s1", image: "nginx:1.27", composeStack: "shop" })
    const own = dashboardProjects([...panel, shop])
    expect([...own].sort()).toEqual(["just-dashboard", "ops-panel"])
    expect(isDashboardStack("ops-panel", panel)).toBe(true)
    expect(ownerOf(panel[1], new Map(), { own })).toMatchObject({ kind: "dashboard" })
    // A chosen Stop leaves the dashboard's out, the server's word alone.
    const plan = bulkPlan([...panel, shop], "stop", own)
    expect(plan.apply.map((c) => c.id)).toEqual(["s1"])
    expect(plan.own.map((c) => c.id)).toEqual(["p1", "p2"])
    // A deployment's container is a deployment's, whatever it is said to be.
    const deployed = container({
      name: "jd-e7-web-1",
      composeStack: "jd-e7",
      labels: { "io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": "7" },
      own: true,
    })
    expect(dashboardProjects([deployed]).has("jd-e7")).toBe(false)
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
    const owner = (c) => ownerOf(c, environments)
    const bucketOf = (c) => containerBucket(c)
    const find = (filter) => matchingContainers(rows, filter, bucketOf, owner).map((c) => c.id)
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

  // Docker refuses these; counting them only sent calls that came back failed.
  test("start leaves out what is dead or being removed, and remove what is being removed", () => {
    const odd = [
      container({ id: "dead", state: "dead", status: "Dead" }),
      container({ id: "going", state: "removing", status: "Removal In Progress" }),
      container({ id: "new", state: "created", status: "Created" }),
    ]
    expect(bulkPlan(odd, "start").apply.map((c) => c.id)).toEqual(["new"])
    expect(bulkPlan(odd, "remove").apply.map((c) => c.id)).toEqual(["dead", "new"])
  })

  test("what skips the dashboard's own: only the verbs shown that leave one out", () => {
    const running = [
      container({ id: "a" }),
      container({ id: "self", composeStack: "just-dashboard" }),
    ]
    expect(skippingVerbs(running, ["start", "restart", "stop", "remove"])).toEqual({
      actions: ["restart", "stop", "remove"],
      services: 1,
      parts: [],
    })
    // An operator offered only Start is skipped nothing, and Start reaches a stopped one.
    expect(skippingVerbs(running, ["start"]).actions).toEqual([])
    const stopped = [
      container({
        id: "self",
        composeStack: "just-dashboard",
        state: "exited",
        status: "Exited (0)",
      }),
    ]
    expect(skippingVerbs(stopped, ["start", "restart", "stop", "remove"]).actions).toEqual([
      "remove",
    ])
  })

  test("the dashboard's updater is in no bulk verb, Start included, by its name or its label", () => {
    const updater = container({
      id: "up",
      name: "just-dashboard-updater",
      image: "just-dashboard-backend:latest",
      labels: { "com.just-dashboard.role": "updater" },
    })
    const web = container({ id: "web" })
    for (const action of ["restart", "stop", "remove"]) {
      const plan = bulkPlan([updater, web], action)
      expect(plan.apply.map((c) => c.id)).toEqual(["web"])
      expect(plan.own.map((c) => c.id)).toEqual(["up"])
    }
    // Stopped mid-run, started again it would begin the upgrade over.
    const stopped = { ...updater, state: "exited", status: "Exited (137) 3 minutes ago" }
    expect(bulkPlan([stopped], "start")).toEqual({ apply: [], own: [stopped] })
    // The bar's note says which.
    const alone = skippingVerbs([updater], ["start", "restart", "stop", "remove"])
    expect(alone).toEqual({
      actions: ["restart", "stop", "remove"],
      services: 0,
      parts: [{ words: "updater", count: 1 }],
    })
    expect(skippedWords(alone, "Restart, Stop and Remove")).toBe(
      "The dashboard's updater is skipped by Restart, Stop and Remove",
    )
    const self = container({ id: "self", composeStack: "just-dashboard" })
    const proxy = container({ id: "proxy", composeStack: "just-dashboard" })
    expect(skippedWords(skippingVerbs([updater, self], ["stop"]), "Stop")).toBe(
      "The dashboard's own container and its updater are skipped by Stop",
    )
    expect(skippedWords(skippingVerbs([updater, self, proxy], ["stop"]), "Stop")).toBe(
      "The dashboard's own containers and its updater are skipped by Stop",
    )
    expect(skippedWords(skippingVerbs([self], ["stop"]), "Stop")).toBe(
      "The dashboard's own container is skipped by Stop",
    )
  })

  test("the restart that applies the dashboard's settings is left out as its updater is", () => {
    const restart = container({
      id: "re",
      name: "just-dashboard-reconfigure",
      image: "just-dashboard-backend:latest",
      labels: { "com.just-dashboard.role": "reconfigure" },
    })
    const web = container({ id: "web" })
    for (const action of ["restart", "stop", "remove"]) {
      expect(bulkPlan([restart, web], action).apply.map((c) => c.id)).toEqual(["web"])
    }
    const stopped = { ...restart, state: "exited", status: "Exited (137) 1 minute ago" }
    expect(bulkPlan([stopped], "start").apply).toEqual([])
    expect(skippedWords(skippingVerbs([restart], ["stop"]), "Stop")).toBe(
      "The dashboard's settings restart is skipped by Stop",
    )
  })
})

describe("the toast after a bulk verb", () => {
  test("names three and says how many more", () => {
    expect(someNames(["a"])).toBe("a")
    expect(someNames(["a", "b"])).toBe("a and b")
    expect(someNames(["a", "b", "c"])).toBe("a, b and c")
    expect(someNames(["a", "b", "c", "d", "e"])).toBe("a, b, c and 2 more")
  })

  test("gives the reason, or says the reasons differ", () => {
    const one = bulkFailureWords(
      "stop",
      [
        { name: "web", reason: "Not found." },
        { name: "db", reason: "Not found." },
      ],
      12,
    )
    expect(one).toEqual({
      title: "Could not stop web and db (12 stopped)",
      description: "Not found.",
    })
    const many = bulkFailureWords(
      "remove",
      [
        { name: "a", reason: "Not found." },
        { name: "b", reason: "Conflict." },
        { name: "c", reason: "Internal error." },
        { name: "d", reason: "Not found." },
      ],
      0,
    )
    expect(many.title).toBe("Could not remove a, b, c and 1 more")
    expect(many.description).toBe("For different reasons: Not found. Conflict. And 1 other.")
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
  const loops = restartLoops(entries, NOW)
  expect(loops.get(web.id)).toMatch(/^restarted ×4 in \d+ (s|min) · exit 1$/)
  expect(restartLoops(recentEntries([event(60, "start", web)]), NOW).size).toBe(0)
})

test("restartLoops says only a recent loop: two restarts pressed days ago are no news", () => {
  const web = { id: "w".repeat(64), name: "web" }
  // A `docker restart`: kill, die, (stop,) start, restart.
  const pressed = (secondsAgo) => [
    event(secondsAgo, "kill", web),
    event(secondsAgo - 0.4, "die", { ...web, exitCode: "143" }),
    event(secondsAgo - 0.8, "start", web),
    event(secondsAgo - 0.9, "restart", web),
  ]
  const days = 3 * 86_400
  const old = recentEntries([...pressed(days), ...pressed(days - 300)])
  expect(old.some((entry) => entry.kind === "loop")).toBe(true)
  expect(restartLoops(old, NOW).size).toBe(0)
  // Two crashes minutes ago are still said.
  const crashed = (secondsAgo) => [
    event(secondsAgo, "die", { ...web, exitCode: "143" }),
    event(secondsAgo - 0.8, "start", web),
  ]
  expect(restartLoops(recentEntries([...crashed(360), ...crashed(60)]), NOW).get(web.id)).toBe(
    "restarted ×2 in 5 min · exit 143",
  )
  // The same two crashes three days ago are not: the loop's age decides, not
  // only who asked for it.
  const stale = recentEntries([...crashed(days), ...crashed(days - 300)])
  expect(stale.some((entry) => entry.kind === "loop")).toBe(true)
  expect(restartLoops(stale, NOW).size).toBe(0)
})

test("restartLoops says nothing of restarts somebody asked for, even minutes ago", () => {
  const web = { id: "w".repeat(64), name: "web" }
  const pressed = (secondsAgo) => [
    event(secondsAgo, "kill", web),
    event(secondsAgo - 0.4, "die", { ...web, exitCode: "143" }),
    event(secondsAgo - 0.8, "start", web),
    event(secondsAgo - 0.9, "restart", web),
  ]
  const crashed = (secondsAgo) => [
    event(secondsAgo, "die", { ...web, exitCode: "143" }),
    event(secondsAgo - 0.8, "start", web),
  ]
  const asked = recentEntries([...pressed(360), ...pressed(60)])
  expect(asked.some((entry) => entry.kind === "loop")).toBe(true)
  expect(restartLoops(asked, NOW).size).toBe(0)
  // One exit nobody asked for among them is a loop again.
  expect(
    restartLoops(recentEntries([...pressed(360), ...crashed(200), ...pressed(60)]), NOW).get(
      web.id,
    ),
  ).toMatch(/^restarted ×3 in \d+ min · exit 143$/)
})

test("restartLoops counts a kill as asked for only just before the exit, whatever it sent", () => {
  const web = { id: "w".repeat(64), name: "web" }
  // A kill that sent `signal`, and the exit `after` seconds later.
  const cycle = (secondsAgo, signal, after = 0.4) => [
    event(secondsAgo, "kill", { ...web, signal }),
    event(secondsAgo - after, "die", { ...web, exitCode: "143" }),
    event(secondsAgo - after - 0.4, "start", web),
  ]
  const said = (events) => restartLoops(recentEntries(events), NOW).get(web.id)
  // Whatever the image stops with: TERM, KILL, postgres's INT, nginx's QUIT,
  // haproxy's USR1, httpd's WINCH, by number or by name, or nothing said.
  for (const signal of ["15", "9", "2", "3", "10", "28", "SIGTERM", "KILL", "SIGQUIT", undefined]) {
    expect(said([...cycle(360, signal), ...cycle(60, signal)])).toBeUndefined()
  }
  // A reload's HUP and a crash a minute after it: the crash was nobody's doing.
  expect(said([...cycle(420, "1", 60), ...cycle(150, "1", 60)])).toMatch(/^restarted ×2 in/)
  // A stop explains the exit that follows within seconds, not one a minute on.
  expect(said([...cycle(360, "15", 45), ...cycle(60, "15")])).toMatch(/^restarted ×2 in/)
  expect(said([...cycle(360, "15", 25), ...cycle(60, "15", 25)])).toBeUndefined()
})

test("a deployment is stopped from its page, and a preview from its pull request", () => {
  expect(deploymentAdvice("stop", [{}])).toBe(
    "Stopped here, a deployment reads as down rather than stopped on purpose; its own page stops it and says so.",
  )
  expect(deploymentAdvice("remove", [{}])).toBe(
    "Removed here, a deployment has nothing running until it is deployed again; its own page stops it instead.",
  )
  expect(deploymentAdvice("stop", [{ preview: true }])).toBe(
    "Stopped here, a preview reads as down rather than stopped on purpose; it is closed from its pull request instead.",
  )
  expect(deploymentAdvice("remove", [{}, { preview: true }])).toContain(
    "its own page stops it instead, and a preview is closed from its pull request.",
  )
})
