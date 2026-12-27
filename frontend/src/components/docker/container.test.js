import { describe, expect, test } from "bun:test"
import {
  companyOf,
  containerVerdict,
  envKind,
  killedForMemory,
  networkRows,
  portAccess,
  portRows,
  reachWords,
  recordedPeak,
  restartWords,
  sinceWords,
  builtByProject,
  imageWords,
  shortImage,
  splitImage,
  upWords,
} from "./container"
import { crashed, exitWords } from "./words"

const container = (over) => ({
  id: "a",
  name: "a",
  state: "running",
  networks: ["bridge"],
  exitCode: 0,
  hasHealthcheck: false,
  ...over,
})

describe("exitWords", () => {
  // The three signals a stop sends read as a stop, not as a failure.
  test("names the signals a stop sends", () => {
    expect(exitWords(0)).toBe("exited cleanly")
    expect(exitWords(130)).toBe("interrupted")
    expect(exitWords(137)).toBe("killed")
    expect(exitWords(143)).toBe("stopped")
    expect(exitWords(1)).toBe("exit 1")
  })

  test("calls only the program's own failures a crash", () => {
    expect(crashed(1)).toBe(true)
    expect(crashed(139)).toBe(true)
    for (const code of [0, 130, 137, 143]) expect(crashed(code)).toBe(false)
  })
})

describe("containerVerdict", () => {
  test("says whether anything checks a running container", () => {
    expect(containerVerdict(container({ health: "healthy", hasHealthcheck: true }))).toEqual({
      tone: "running",
      word: "Running",
      detail: "healthy",
      live: true,
    })
    expect(containerVerdict(container({})).detail).toBe("no health check")
    expect(containerVerdict(container({ health: "starting", hasHealthcheck: true })).tone).toBe(
      "warning",
    )
  })

  // Docker calls both of these running; the reader would not.
  test("reads reported health checks and restart state", () => {
    expect(containerVerdict(container({ health: "unhealthy" }))).toMatchObject({
      tone: "danger",
      word: "Failing its health check",
    })
    expect(containerVerdict(container({})).word).toBe("Running")
    expect(containerVerdict(container({ state: "restarting", exitCode: 1 }))).toMatchObject({
      tone: "warning",
      word: "Restarting",
    })
    // A restart nobody is looping through is amber, on its way somewhere.
    expect(containerVerdict(container({ state: "restarting" })).tone).toBe("warning")
  })

  test("tells a crash from a stop", () => {
    expect(containerVerdict(container({ state: "exited", exitCode: 1 }))).toMatchObject({
      tone: "danger",
      word: "Crashed",
      detail: "exit 1",
      live: false,
    })
    expect(containerVerdict(container({ state: "exited", exitCode: 143 }))).toMatchObject({
      tone: "stopped",
      word: "Stopped",
      detail: "stopped",
    })
    expect(containerVerdict(container({ state: "created" })).word).toBe("Never started")
  })

  // The rail beside it reads a 137 the kernel caused as Out of memory; the
  // line says the same of the same container.
  test("says a kill for memory as the rail does", () => {
    expect(containerVerdict(container({ state: "exited", exitCode: 137 }), true)).toMatchObject({
      tone: "danger",
      word: "Out of memory",
      detail: "killed for memory",
    })
    expect(containerVerdict(container({ state: "exited", exitCode: 137 })).word).toBe("Stopped")
  })
})

// The line reads the rail's set once the rail has its list, and Docker's
// flag off its own inspect until then, so a kill for memory never reads
// Stopped for the moment the rail is reading.
describe("killedForMemory", () => {
  const killed = container({ id: "k", state: "exited", exitCode: 137, oomKilled: true })
  test("by Docker's flag on a 137 while the rail reads", () => {
    expect(killedForMemory(killed, undefined)).toBe(true)
    expect(killedForMemory({ ...killed, exitCode: 0 }, undefined)).toBe(false)
    expect(killedForMemory({ ...killed, state: "running" }, undefined)).toBe(false)
  })
  test("by the rail's set once it has its list, where the log's word wins", () => {
    expect(killedForMemory(killed, new Set())).toBe(false)
    expect(killedForMemory({ ...killed, oomKilled: false }, new Set(["k"]))).toBe(true)
  })
})

describe("restartWords", () => {
  test("says the policy as what it does", () => {
    expect(restartWords("unless-stopped")).toBe("restarted unless stopped")
    expect(restartWords("always")).toBe("always restarted")
    expect(restartWords("on-failure:5")).toBe("restarted on failure, up to 5 times")
    expect(restartWords("no")).toBe("never restarted")
    expect(restartWords(undefined)).toBe("never restarted")
  })
})

describe("upWords", () => {
  test("ticks from the start against the clock it is given", () => {
    const now = Date.UTC(2026, 9, 8, 12, 0, 0)
    expect(upWords(new Date(now - 90 * 60_000).toISOString(), now)).toBe("up 1h 30m")
    expect(upWords(undefined, now)).toBeUndefined()
    // Docker's zero time for a container that never started.
    expect(upWords("0001-01-01T00:00:00Z", now)).toBeUndefined()
  })
})

describe("companyOf", () => {
  const web = container({
    id: "web",
    name: "shop-web-1",
    composeStack: "shop",
    composeService: "web",
  })
  const db = container({ id: "db", name: "shop-db-1", composeStack: "shop", composeService: "db" })
  const other = container({ id: "x", name: "x", composeStack: "blog" })

  test("is the compose project, in the order of its services, with the container in it", () => {
    const company = companyOf(web, [web, other, db])
    expect(company.kind).toBe("stack")
    expect(company.name).toBe("shop")
    expect(company.containers.map((one) => one.id)).toEqual(["db", "web"])
  })

  test("falls back to its own networks, never to the default bridge", () => {
    const api = container({ id: "api", networks: ["backend"] })
    const cache = container({ id: "cache", networks: ["backend", "bridge"] })
    const lonely = container({ id: "lonely", networks: ["bridge"] })
    expect(companyOf(api, [api, cache, lonely])).toMatchObject({ kind: "network", name: "backend" })
    expect(companyOf(api, [api, cache, lonely]).containers).toHaveLength(2)
    expect(companyOf(lonely, [api, cache, lonely])).toBeUndefined()
  })

  test("is nothing for a project of one", () => {
    expect(companyOf(other, [web, db, other])).toBeUndefined()
  })
})

describe("portRows", () => {
  const exposure = [
    {
      hostIp: "127.0.0.1",
      hostPort: 5678,
      containerPort: 5678,
      protocol: "tcp",
      scope: "loopback",
    },
    { hostIp: "0.0.0.0", hostPort: 9464, containerPort: 9464, protocol: "tcp", scope: "all" },
    { hostIp: "::1", hostPort: 8080, containerPort: 80, protocol: "tcp", scope: "loopback" },
    { containerPort: 3000, protocol: "tcp", scope: "internal" },
  ]

  test("writes each binding as it is typed", () => {
    expect(portRows(exposure, undefined).map((row) => row.published)).toEqual([
      "127.0.0.1:5678",
      "0.0.0.0:9464",
      "[::1]:8080",
      "not published",
    ])
  })

  test("joins each binding to the route traced from it", () => {
    const routes = [
      { ...exposure[0], reach: "proxied", vhost: "n8n.test" },
      { ...exposure[1], reach: "external" },
    ]
    const rows = portRows(exposure, routes)
    expect(reachWords(rows[0])).toEqual({ word: "through n8n.test", tone: "running" })
    expect(reachWords(rows[1])).toEqual({ word: "from anywhere", tone: "warning" })
    // Not traced yet: the binding alone still says something true.
    expect(reachWords(rows[2]).word).toBe("from this server only")
    expect(reachWords(rows[3]).word).toBe("from its networks only")
  })

  test("the container distinguishes what is bound from what might be reachable", () => {
    expect(portAccess({ scope: "all", route: { reach: "external" } })).toEqual({
      word: "External access possible",
      tone: "warning",
    })
    expect(portAccess({ scope: "all", route: { reach: "unknown" } }).word).toBe(
      "External access unknown",
    )
    expect(portAccess({ scope: "all" }).word).toBe("All interfaces")
    expect(portAccess({ scope: "private", route: { reach: "unknown" } }).word).toBe(
      "One host address",
    )
    expect(portAccess({ scope: "private", route: { reach: "blocked" } }).word).toBe(
      "blocked by the firewall",
    )
    expect(
      portAccess({ scope: "private", route: { reach: "proxied", vhost: "web.test" } }).word,
    ).toBe("through web.test")
    expect(portAccess({ scope: "loopback" }).word).toBe("from this server only")
  })

  test("does not apply an older route when the host port was remapped", () => {
    const [row] = portRows(
      [{ ...exposure[0], containerPort: 80 }],
      [{ ...exposure[0], reach: "proxied" }],
    )
    expect(row.route).toBeUndefined()
  })

  test("each family has its own address and trace, including on every interface", () => {
    const [four, six, udp] = portRows([
      exposure[1],
      { ...exposure[1], hostIp: "::", ipv6: true },
      { ...exposure[1], protocol: "udp" },
    ])
    expect(four.published).toBe("0.0.0.0:9464")
    expect(six.published).toBe("[::]:9464")
    expect(four.trace).toEqual({ hostPort: 9464, family: "inet", protocol: "tcp" })
    expect(six.trace).toEqual({ hostPort: 9464, family: "inet6", protocol: "tcp" })
    expect(udp.trace).toEqual({ hostPort: 9464, family: "inet", protocol: "udp" })
  })

  test("never offers an ambiguous or unsupported trace", () => {
    const rows = portRows([
      exposure[0],
      { ...exposure[0], hostIp: "127.0.0.2" },
      { ...exposure[0], protocol: "sctp" },
      exposure[3],
    ])
    for (const row of rows) expect(row.trace).toBeUndefined()
  })

  test("keeps the binding's address and family, which the path to a port is asked for", () => {
    const rows = portRows([...exposure, { ...exposure[2], ipv6: true }], undefined)
    expect(rows[2]).toMatchObject({ hostIp: "::1", hostPort: 8080 })
    expect(rows[4].ipv6).toBe(true)
  })
})

describe("networkRows", () => {
  test("keeps stable rows, both address families and only meaningful aliases", () => {
    const id = "0123456789abcdef"
    const networkDetails = [
      {
        name: "proxy",
        ipAddress: "",
        ipv6Address: "fd00::7",
        aliases: [id.slice(0, 12), id, "", "web", "web", "api"],
      },
      { name: "bridge", ipAddress: "172.17.0.7", ipv6Address: "fd00::1", aliases: [] },
      { name: "none", ipAddress: "", aliases: [] },
    ]
    const [bridge, none, proxy] = networkRows({ id, networkDetails })
    expect(bridge).toMatchObject({
      name: "bridge",
      addresses: ["172.17.0.7", "fd00::1"],
      aliases: [],
    })
    expect(none.addresses).toEqual([])
    expect(proxy).toMatchObject({ name: "proxy", addresses: ["fd00::7"], aliases: ["web", "api"] })
    expect(networkDetails[0].name).toBe("proxy")
  })
})

describe("recordedPeak", () => {
  test("keeps a stopped container's busiest reading and distinguishes zero from a gap", () => {
    const cpu = (point) => point.cpu
    expect(recordedPeak([{ cpu: null }, { cpu: 30 }, { cpu: 12 }], cpu)).toBe(30)
    expect(recordedPeak([{ cpu: 0 }, { cpu: null }], cpu)).toBe(0)
    expect(recordedPeak([{ cpu: null }, { cpu: NaN }], cpu)).toBeUndefined()
    expect(recordedPeak(undefined, cpu)).toBeUndefined()
  })
})

describe("splitImage", () => {
  // A registry's port is a colon too; the tag is after the last slash.
  test("finds the tag after the repository, not the registry's port", () => {
    expect(splitImage("docker.n8n.io/n8nio/n8n:1.98.2")).toEqual([
      "docker.n8n.io/n8nio/n8n",
      "1.98.2",
    ])
    expect(splitImage("registry.local:5000/team/api")).toEqual([
      "registry.local:5000/team/api",
      undefined,
    ])
    expect(splitImage("postgres:16-alpine")).toEqual(["postgres", "16-alpine"])
    expect(splitImage("nginx@sha256:0123456789abcdef0123")[0]).toBe("nginx")
  })
})

describe("imageWords", () => {
  test("drops the registry's host, a port in it included, and Docker Hub's library", () => {
    expect(imageWords("docker.n8n.io/n8nio/n8n:1.98.2")).toEqual({
      name: "n8nio/n8n",
      tag: ":1.98.2",
    })
    expect(imageWords("registry.example.test:5000/team/api:2.1")).toEqual({
      name: "team/api",
      tag: ":2.1",
    })
    expect(imageWords("localhost:5000/api")).toEqual({ name: "api", tag: undefined })
    expect(imageWords("docker.io/library/postgres:16")).toEqual({ name: "postgres", tag: ":16" })
    expect(imageWords("redis")).toEqual({ name: "redis", tag: undefined })
    expect(shortImage("library")).toBe("library")
  })

  // A digest is not a tag: it was drawn as `nginx:sha256:…`.
  test("says an image pinned only by digest with its own separator, and a tag over its digest", () => {
    const digest = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    expect(imageWords(`nginx@${digest}`)).toEqual({ name: "nginx", tag: "@sha256:0123456789ab" })
    expect(imageWords(`ghcr.io/acme/app:1.4@${digest}`)).toEqual({ name: "acme/app", tag: ":1.4" })
  })

  // `docker run <id>` leaves the id as the image: no repository, and no
  // sixty-four characters that never truncate on the line.
  test("says an image id as its short id", () => {
    const id = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    expect(imageWords(`sha256:${id}`)).toEqual({ name: "0123456789ab" })
    expect(imageWords("0123456789ab")).toEqual({ name: "0123456789ab" })
  })
})

describe("builtByProject", () => {
  test("is the image compose names after the project and the service, untagged or latest", () => {
    expect(builtByProject("shop-api", "shop", "api")).toBe(true)
    expect(builtByProject("shop_api:latest", "shop", "api")).toBe(true)
    expect(builtByProject("registry.example.test/shop-api", "shop", "api")).toBe(true)
    expect(builtByProject("shop-api:1.2", "shop", "api")).toBe(false)
    expect(builtByProject("n8nio/n8n:1.98.2", "automations", "n8n")).toBe(false)
    expect(builtByProject("shop-api", undefined, "api")).toBe(false)
  })
})

describe("sinceWords", () => {
  test("counts from Docker's status without repeating its exit code", () => {
    expect(sinceWords("exited", "Exited (1) 3 hours ago")).toBe("stopped 3 hours ago")
    expect(sinceWords("exited", "Exited (0) About an hour ago")).toBe("stopped about an hour ago")
    expect(sinceWords("restarting", "Restarting (1) 8 seconds ago")).toBe("last exit 8 seconds ago")
    expect(sinceWords("created", "Created")).toBeUndefined()
  })
})

describe("envKind", () => {
  test("reads what a value is, and a credential by its name alone", () => {
    expect(envKind("https://automations.example.test/", false)).toBe("address")
    expect(envKind("postgres://n8n@postgres:5432/n8n", false)).toBe("address")
    expect(envKind("automations.example.test", false)).toBe("address")
    expect(envKind("redis:6379", false)).toBe("address")
    expect(envKind("true", false)).toBe("flag")
    expect(envKind("5678", false)).toBe("number")
    expect(envKind("/usr/local/bin:/usr/bin", false)).toBe("path")
    expect(envKind("Europe/Chisinau", false)).toBe("text")
    expect(envKind("queue", false)).toBe("text")
    expect(envKind("https://hooks.example/abc", true)).toBe("credential")
  })
})
