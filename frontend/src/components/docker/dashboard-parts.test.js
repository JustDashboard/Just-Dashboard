import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { dashboardPart } from "./dashboard-parts"
import {
  bulkPlan,
  groupByOwner,
  isDashboards,
  matchingContainers,
  ownerKey,
  ownerOf,
  ownersOf,
  skippedWords,
  skippingVerbs,
} from "./containers"

const container = (over) => ({
  id: over.name ?? "id",
  name: "plain",
  image: "busybox:1",
  state: "running",
  status: "Up 2 hours",
  labels: {},
  ...over,
})

/*
 * Every container the backend starts for one of its features: what the bar
 * calls it, the label it is started with, the name it runs under where the
 * name is the dashboard's own, and the file that says so.
 */
const KINDS = [
  {
    words: "ingress",
    label: ["com.just-dashboard.ingress", "true"],
    name: "just-dashboard-ingress",
    file: "proxysvc/docker_caddy_provision.go",
  },
  {
    words: "tailnet gate",
    label: ["com.just-dashboard.tailnet-gate", "true"],
    name: "just-dashboard-tailnet",
    file: "proxysvc/tailnet_gate.go",
  },
  {
    words: "Cloudflare connector",
    label: ["io.justdashboard.cloudflare-tunnel", "connector"],
    name: "just-dashboard-cloudflared",
    file: "cftunnel/connector.go",
  },
  {
    words: "remote desktop",
    label: ["io.justdashboard.remote-desktop", "engine"],
    name: "just-dashboard-remote-desktop",
    file: "remotedesk/engine.go",
  },
  {
    words: "remote desktop stream",
    label: ["io.justdashboard.remote-desktop", "stream"],
    name: "just-dashboard-remote-stream",
    nameFile: "remotedesk/stream.go",
    file: "remotedesk/engine.go",
  },
  {
    words: "DNS server",
    label: ["io.justdashboard.dns.owner", "8f14e45fceea167a"],
    name: "jd-dns-8f14e45fceea167a",
    literal: "jd-dns-",
    nameFile: "dnsservice/provision_model.go",
    file: "dnsservice/provision_docker.go",
  },
  {
    words: "connection pooler",
    label: ["io.just-dashboard.database-pooler", "4"],
    file: "api/database_pooler.go",
  },
  {
    words: "image scan",
    label: ["io.just-dashboard.image-scan", "scan"],
    name: "jd-image-scan-copy-a1b2c3",
    literal: "jd-image-scan-copy-",
    nameFile: "imagescan/docker.go",
    file: "imagescan/scanner.go",
  },
  {
    words: "build planner",
    label: ["io.just-dashboard.railpack", "prepare"],
    name: "jd-railpack-prepare-a1b2c3",
    literal: "jd-railpack-prepare-",
    file: "deploy/build_railpack.go",
  },
  {
    words: "image builder",
    name: "buildx_buildkit_jd-build-e5-db-1a2b0",
    literal: "buildx_buildkit_",
    file: "dockerx/buildkit_network.go",
  },
  {
    words: "seed helper",
    label: ["io.just-dashboard.seed", "true"],
    file: "deploy/runtime_seeds.go",
  },
  {
    words: "backup check",
    label: ["io.just-dashboard.restore-check", "12"],
    name: "jd-restore-12-8f14e45fceea",
    literal: "jd-restore-%d-",
    file: "api/backup_recovery.go",
  },
  {
    words: "archive helper",
    label: ["io.just-dashboard.pitr.role", "run"],
    file: "api/database_pitr.go",
  },
  {
    words: "database upgrade helper",
    label: ["io.just-dashboard.database-upgrade", "candidate"],
    file: "api/database_upgrade.go",
  },
]

const SIBLINGS = [
  ["updater", "just-dashboard-updater", "updater"],
  ["reconfigure", "just-dashboard-reconfigure", "settings restart"],
  ["uninstall", "just-dashboard-uninstall", "uninstall"],
]

describe("the dashboard's own containers", () => {
  for (const kind of KINDS) {
    const marks = [
      kind.label && [
        "its label",
        container({ name: "x", labels: { [kind.label[0]]: kind.label[1] } }),
      ],
      kind.name && ["its name", container({ name: kind.name })],
    ].filter(Boolean)

    for (const [how, one] of marks) {
      test(`${kind.words}, by ${how}, is the dashboard's and in no bulk Stop, Restart or Remove`, () => {
        expect(dashboardPart(one)).toEqual({ words: kind.words, sibling: false })
        expect(isDashboards(one)).toBe(true)
        expect(ownerOf(one, new Map())).toMatchObject({
          key: "just-dashboard",
          kind: "dashboard",
          name: "Just Dashboard",
        })
        const web = container({ id: "web", name: "web" })
        for (const action of ["stop", "restart", "remove"]) {
          expect(bulkPlan([one, web], action)).toEqual({ apply: [web], own: [one] })
        }
        // Stopped, Start takes it: nothing it does is half done by a start.
        const stopped = { ...one, state: "exited", status: "Exited (0) 1 hour ago" }
        expect(bulkPlan([stopped], "start")).toEqual({ apply: [stopped], own: [] })
        expect(skippedWords(skippingVerbs([one], ["stop"]), "Stop")).toBe(
          `The dashboard's ${kind.words} is skipped by Stop`,
        )
      })
    }

    test(`${kind.words} is marked as the backend marks it`, () => {
      const source = (file) =>
        readFileSync(join(import.meta.dir, "../../../../backend/internal", file), "utf8")
      if (kind.label) expect(source(kind.file)).toContain(`"${kind.label[0]}"`)
      if (kind.name) expect(source(kind.nameFile ?? kind.file)).toContain(kind.literal ?? kind.name)
    })
  }

  for (const [role, name, words] of SIBLINGS) {
    test(`its ${words} is its sibling, by its role or its name`, () => {
      expect(dashboardPart({ name, labels: {} })).toEqual({ words, sibling: true })
      const labels = { "com.just-dashboard.role": role }
      expect(dashboardPart({ name: "x", labels })).toEqual({ words, sibling: true })
      expect(ownerOf(container({ name }), new Map()).kind).toBe("dashboard")
    })
  }

  test("what only looks like one is not", () => {
    for (const each of [
      container({ name: "updater" }),
      container({ name: "just-dashboard-ingress-2" }),
      container({ name: "my-just-dashboard-ingress" }),
      // A name anyone gives a pooler, and a builder of somebody else's.
      container({ name: "shop-db-pgbouncer" }),
      container({ name: "buildx_buildkit_default0" }),
      container({ name: "jd-restore-notes" }),
      // A role, or a value, the backend does not start anything with.
      container({ name: "x", labels: { "com.just-dashboard.role": "toString" } }),
      container({ name: "x", labels: { "com.just-dashboard.ingress": "false" } }),
      container({ name: "x", labels: { "io.just-dashboard.pitr.role": "copy" } }),
      // The operator's: a database the dashboard provisioned.
      container({ name: "orders-db", labels: { "io.just-dashboard.recipe": "postgres" } }),
    ]) {
      expect(dashboardPart(each)).toBeUndefined()
      expect(isDashboards(each)).toBe(false)
      expect(ownerOf(each, new Map()).kind).toBe("standalone")
    }
  })

  // An image's own LABELs reach its containers.
  test("a deployment's container is a deployment's, whatever its image is labelled", () => {
    const deployed = container({
      name: "jd-e110-r7",
      labels: {
        "io.just-dashboard.managed": "true",
        "io.just-dashboard.environment-id": "110",
        "com.just-dashboard.ingress": "true",
        "com.just-dashboard.role": "updater",
      },
    })
    expect(ownerOf(deployed, new Map()).kind).toBe("deployment")
    expect(isDashboards(deployed)).toBe(false)
    expect(bulkPlan([deployed], "stop")).toEqual({ apply: [deployed], own: [] })
    const stopped = { ...deployed, state: "exited", status: "Exited (0) 1 hour ago" }
    expect(bulkPlan([stopped], "start")).toEqual({ apply: [stopped], own: [] })
  })
})

describe("everything of the dashboard's is one owner", () => {
  const ingress = container({ name: "just-dashboard-ingress" })
  const updater = container({ name: "just-dashboard-updater" })
  const service = container({ name: "just-dashboard-backend-1", composeStack: "just-dashboard" })
  const other = container({ name: "jd-blue-backend-1", composeStack: "jd-blue" })
  const web = container({ name: "web" })
  const own = new Set(["just-dashboard", "jd-blue"])
  const owner = (c) => ownerOf(c, new Map(), { own })

  test("its project, its siblings and its features are one group, opened at its project", () => {
    // The group's page is its project's, whichever of them is read first.
    for (const rows of [
      [ingress, updater, service, web],
      [service, ingress, updater, web],
    ]) {
      expect(ownersOf(rows, owner)).toEqual([
        {
          owner: {
            key: "just-dashboard",
            kind: "dashboard",
            name: "Just Dashboard",
            stack: "just-dashboard",
          },
          count: 3,
        },
        { owner: { key: "(standalone)", kind: "standalone", name: "Standalone" }, count: 1 },
      ])
      const groups = groupByOwner(rows, owner)
      expect(groups.map((g) => [g.owner.name, g.owner.stack, g.rows.length])).toEqual([
        ["Just Dashboard", "just-dashboard", 3],
        ["Standalone", undefined, 1],
      ])
    }
    // With no service of its project listed there is no page to open.
    expect(groupByOwner([ingress, updater], owner)[0].owner.stack).toBeUndefined()
  })

  test("a dashboard under another project name is the same owner", () => {
    expect(ownerKey(other, own)).toBe("just-dashboard")
    expect(ownerKey(other)).toBe("jd-blue")
    expect(ownersOf([other, ingress], owner)).toMatchObject([
      { owner: { kind: "dashboard", stack: "jd-blue" }, count: 2 },
    ])
    expect(ownersOf([other, service], owner)).toMatchObject([
      { owner: { stack: "just-dashboard" }, count: 2 },
    ])
  })

  test("its key narrows the list to all of it, and its name finds all of it", () => {
    const find = (filter) =>
      matchingContainers(
        [ingress, updater, service, other, web],
        { query: "", state: "", stack: "", ...filter },
        () => "running",
        owner,
      ).map((c) => c.name)
    const all = [
      "just-dashboard-ingress",
      "just-dashboard-updater",
      "just-dashboard-backend-1",
      "jd-blue-backend-1",
    ]
    expect(find({ stack: "just-dashboard" })).toEqual(all)
    expect(find({ query: "just dashboard" })).toEqual(all)
    expect(find({ stack: "(standalone)" })).toEqual(["web"])
  })
})

describe("the bar's note names what is left out", () => {
  const note = (...containers) => skippedWords(skippingVerbs(containers, ["remove"]), "Remove")
  const named = (name) => container({ name })
  const service = (id) => container({ id, name: id, composeStack: "just-dashboard" })
  const pooler = (id) =>
    container({ id, name: id, labels: { "io.just-dashboard.database-pooler": id } })

  test("each of what it starts, apart from its project's services", () => {
    expect(note(named("just-dashboard-updater"), named("just-dashboard-reconfigure"))).toBe(
      "The dashboard's updater and settings restart are skipped by Remove",
    )
    expect(note(service("a"), service("b"), named("just-dashboard-ingress"))).toBe(
      "The dashboard's own containers and its ingress are skipped by Remove",
    )
    expect(
      note(service("a"), named("just-dashboard-ingress"), named("just-dashboard-tailnet")),
    ).toBe("The dashboard's own container, its ingress and its tailnet gate are skipped by Remove")
  })

  test("several of one kind are counted, and past three the rest are", () => {
    expect(note(pooler("1"), pooler("2"))).toBe(
      "The dashboard's 2 connection poolers are skipped by Remove",
    )
    expect(
      note(
        service("a"),
        named("just-dashboard-ingress"),
        named("just-dashboard-tailnet"),
        named("just-dashboard-cloudflared"),
        pooler("1"),
        pooler("2"),
      ),
    ).toBe(
      "The dashboard's own container, its ingress, its tailnet gate and 3 more are skipped by Remove",
    )
  })
})
