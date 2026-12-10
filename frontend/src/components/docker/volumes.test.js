import { describe, expect, test } from "bun:test"
import {
  backupOf,
  deletable,
  deleteKeepsFiles,
  groupByOwner,
  holderInForce,
  holderOf,
  holders,
  isAnonymous,
  mountLines,
  ownerShares,
  prunable,
  pruneShare,
  pruneSurprise,
  railCaption,
  redactOption,
  shortName,
  sizeReading,
  splitName,
  standing,
  standingWords,
  storedIn,
  visibleVolumes,
  volumeHref,
  volumeOwner,
  volumeProduct,
  withLiveStates,
} from "./volumes"

const MB = 1024 * 1024

function volume(name, options = {}) {
  return {
    name,
    driver: "local",
    mountpoint: `/var/lib/docker/volumes/${name}/_data`,
    createdAt: options.createdAt ?? "2026-09-01T00:00:00Z",
    scope: "local",
    labels: options.labels ?? {},
    size: options.size ?? 10 * MB,
    refCount: options.refCount ?? (options.usedBy ?? []).length,
    inUse: (options.usedBy ?? []).length > 0,
    usedBy: options.usedBy ?? [],
    ...options.extra,
  }
}

const user = (name, state, stack) => ({
  id: `${name}-id`,
  name,
  state,
  destination: "/data",
  readOnly: false,
  stack,
})

const compose = (project, own) => ({
  "com.docker.compose.project": project,
  "com.docker.compose.volume": own,
})

describe("standing", () => {
  test("a volume a running container mounts is in use", () => {
    expect(standing(volume("a", { usedBy: [user("db", "exited"), user("web", "running")] }))).toBe(
      "running",
    )
  })

  test("a stopped container still holds its volume, as the daemon counts it", () => {
    const held = volume("n8n_data", { usedBy: [user("n8n", "exited")] })
    expect(standing(held)).toBe("stopped")
    expect(prunable(held)).toBe(false)
  })

  // Docker's count is read from a disk-usage walk cached for minutes; after a
  // `docker compose down` in a shell it still says 1 while the prune deletes.
  test("a stale reference count does not hold what nothing mounts", () => {
    const left = volume("nextcloud_db", { refCount: 1, labels: compose("nextcloud", "db") })
    expect(standing(left)).toBe("down")
    expect(prunable(left)).toBe(true)
  })

  test("a stack taken down leaves its volumes behind, and a prune takes them", () => {
    const left = volume("nextcloud_db", { labels: compose("nextcloud", "db") })
    expect(standing(left)).toBe("down")
    expect(prunable(left)).toBe(true)
    expect(holderOf(left)).toEqual({ key: "stack:nextcloud", name: "nextcloud", kind: "stack" })
  })

  test("anonymous by Docker's label, or by the hash before it labelled them", () => {
    expect(isAnonymous(volume("x", { labels: { "com.docker.volume.anonymous": "" } }))).toBe(true)
    expect(isAnonymous(volume("a".repeat(64)))).toBe(true)
    expect(isAnonymous(volume("my-data"))).toBe(false)
    expect(standing(volume("b".repeat(64)))).toBe("anonymous")
    expect(standing(volume("my-data"))).toBe("loose")
  })
})

describe("prunable", () => {
  test("the daemon skips other drivers and local volumes with options", () => {
    expect(prunable(volume("plugin", { extra: { driver: "rclone" } }))).toBe(false)
    expect(prunable(volume("nfs", { extra: { mountType: "nfs" } }))).toBe(false)
    expect(prunable(volume("plain"))).toBe(true)
  })

  test("what a prune did beside what it was shown to do", () => {
    expect(pruneSurprise(["a", "b"], ["a", "b"])).toEqual({ extra: [], kept: [] })
    expect(pruneSurprise(["a", "b"], ["a", "c"])).toEqual({ extra: ["c"], kept: ["b"] })
  })

  test("the share counts measured bytes only", () => {
    const share = pruneShare([
      volume("a", { size: 5 * MB }),
      volume("b", { size: -1, refCount: -1 }),
      volume("c", { usedBy: [user("x", "running")] }),
    ])
    expect(share.volumes.map((v) => v.name)).toEqual(["a", "b"])
    expect(share.size).toBe(5 * MB)
  })
})

describe("sizeReading", () => {
  test("names the three things a dash used to mean", () => {
    expect(sizeReading(volume("a", { size: 3 }))).toEqual({ bytes: 3 })
    expect(sizeReading(volume("a", { size: 0, refCount: 0 }))).toEqual({ word: "empty" })
    expect(sizeReading(volume("a", { size: 0, refCount: -1 }))).toEqual({ word: "not measured" })
    expect(
      sizeReading(volume("a", { size: -1, refCount: -1, extra: { driver: "rclone" } })),
    ).toEqual({ word: "not measurable" })
    // Docker's walk skips a local volume that mounts something else.
    expect(
      sizeReading(volume("a", { size: 0, refCount: -1, extra: { mountType: "nfs" } })),
    ).toEqual({ word: "not measurable" })
  })
})

test("splitName steps back the project only when Compose wrote the name", () => {
  expect(splitName(volume("shop_pgdata", { labels: compose("shop", "pgdata") }))).toEqual({
    prefix: "shop_",
    rest: "pgdata",
  })
  expect(splitName(volume("custom", { labels: compose("shop", "pgdata") }))).toEqual({
    prefix: "",
    rest: "custom",
  })
})

test("holders sum each stack, each lone container and what nothing mounts", () => {
  const list = holders([
    volume("shop_db", { size: 20 * MB, usedBy: [user("shop-db-1", "running", "shop")] }),
    volume("shop_files", { size: 30 * MB, usedBy: [user("shop-web-1", "running", "shop")] }),
    volume("minio", { size: 40 * MB, usedBy: [user("minio", "running")] }),
    volume("old_db", { size: 5 * MB, labels: compose("old", "db") }),
    volume("loose", { size: 1 * MB }),
  ])
  expect(list.map((h) => [h.name, h.size / MB, h.volumes.length, h.down])).toEqual([
    ["shop", 50, 2, false],
    ["minio", 40, 1, false],
    ["old", 5, 1, true],
    ["Nothing", 1, 1, false],
  ])
})

test("backupOf tells a paused job from no job", () => {
  const base = { kind: "volume", id: "v", name: "v", suggest: { name: "v", sources: [] } }
  expect(
    backupOf({
      ...base,
      coveredBy: [{ jobId: 1, jobName: "Nightly", enabled: true }],
      protected: true,
      lastBackupAt: "2026-10-08T00:00:00Z",
    }),
  ).toEqual({
    state: "protected",
    jobs: [{ id: 1, name: "Nightly", enabled: true }],
    lastAt: "2026-10-08T00:00:00Z",
  })
  expect(
    backupOf({
      ...base,
      coveredBy: [{ jobId: 2, jobName: "Weekly", enabled: false }],
      protected: false,
    }).state,
  ).toBe("paused")
  expect(backupOf({ ...base, coveredBy: [], protected: false }).state).toBe("none")
  expect(backupOf(undefined)).toBeUndefined()
})

test("live states replace a user's state without touching unchanged volumes", () => {
  const still = volume("a", { usedBy: [user("a", "running")] })
  const moved = volume("b", { usedBy: [user("b", "running")] })
  const next = withLiveStates([still, moved], new Map([["b-id", "exited"]]))
  expect(next[0]).toBe(still)
  expect(next[1].usedBy[0].state).toBe("exited")
  expect(standing(next[1])).toBe("stopped")
})

describe("visibleVolumes", () => {
  const list = [
    volume("big", {
      size: 90 * MB,
      usedBy: [user("minio", "running")],
      createdAt: "2026-01-01T00:00:00Z",
    }),
    volume("mid", {
      size: 50 * MB,
      usedBy: [user("n8n", "exited")],
      createdAt: "2026-03-01T00:00:00Z",
    }),
    volume("gone_db", {
      size: 20 * MB,
      labels: compose("gone", "db"),
      createdAt: "2026-05-01T00:00:00Z",
    }),
    volume("c".repeat(64), { size: 1 * MB, createdAt: "2026-07-01T00:00:00Z" }),
  ]
  const base = {
    query: "",
    show: "all",
    holder: "",
    sort: { key: "size", desc: true },
    backups: new Map([
      ["big", { state: "protected", jobs: [] }],
      ["mid", { state: "none", jobs: [] }],
    ]),
  }
  const names = (options) =>
    visibleVolumes(list, { ...base, ...options }).map((v) => v.name.slice(0, 8))

  test("largest first by default, and every column orders both ways", () => {
    expect(names({})).toEqual(["big", "mid", "gone_db", "cccccccc"])
    expect(names({ sort: { key: "created", desc: true } })).toEqual([
      "cccccccc",
      "gone_db",
      "mid",
      "big",
    ])
    expect(names({ sort: { key: "standing", desc: false } })).toEqual([
      "big",
      "mid",
      "gone_db",
      "cccccccc",
    ])
    expect(names({ sort: { key: "name", desc: false } })).toEqual([
      "big",
      "cccccccc",
      "gone_db",
      "mid",
    ])
  })

  test("the chips narrow by standing and by backup", () => {
    expect(names({ show: "unmounted" })).toEqual(["gone_db", "cccccccc"])
    expect(names({ show: "stopped" })).toEqual(["mid"])
    // Only volumes the Backups page answered for can be called unprotected.
    expect(names({ show: "unprotected" })).toEqual(["mid"])
  })

  test("search reads the containers, their paths and the holder", () => {
    expect(names({ query: "n8n" })).toEqual(["mid"])
    expect(names({ query: "gone" })).toEqual(["gone_db"])
    expect(names({ query: "/data" })).toEqual(["big", "mid"])
  })

  test("the holder menu narrows to a holder, by the holder's key alone without owners", () => {
    expect(names({ holder: "stack:gone" })).toEqual(["gone_db"])
    expect(names({ holder: "none" })).toEqual(["cccccccc"])
  })

  test("with owners, the holder is the owner's key and the search reads its name", () => {
    const ownerOf = (v) =>
      v.name === "gone_db"
        ? { key: "deployment:4", kind: "deployment", name: "status-page" }
        : { key: "x", kind: "none", name: "Nothing mounts it" }
    expect(names({ holder: "deployment:4", ownerOf })).toEqual(["gone_db"])
    expect(names({ holder: "stack:gone", ownerOf })).toEqual([])
    expect(names({ query: "status-page", ownerOf })).toEqual(["gone_db"])
  })

  test("the Reclaimable chip keeps what a prune takes, and no more", () => {
    const cifs = volume("nas", { size: 0, extra: { mountType: "cifs" } })
    expect(
      visibleVolumes([...list, cifs], { ...base, show: "prunable" }).map((v) => v.name.slice(0, 8)),
    ).toEqual(["gone_db", "cccccccc"])
  })
})

describe("volumeOwner", () => {
  const deployment = {
    key: "deployment:12",
    kind: "deployment",
    name: "status-page",
    stack: "jd-e12",
    project: { id: 3, name: "status-page", environmentId: 12 },
  }
  const owners = new Map([
    ["web-id", deployment],
    ["proxy-id", { key: "just-dashboard", kind: "dashboard", name: "Just Dashboard" }],
    ["shop-id", { key: "shop", kind: "stack", name: "shop", stack: "shop" }],
    ["minio-id", { key: "(standalone)", kind: "standalone", name: "Standalone" }],
  ])
  const context = {
    ownerOfContainer: (id) => owners.get(id),
    environments: new Map([[14, { id: 5, name: "wiki", environmentId: 14 }]]),
    own: new Set(["just-dashboard"]),
  }

  test("a deployment's volume is named by its project, not its compose project", () => {
    const v = volume("jd-e12_data", {
      labels: compose("jd-e12", "data"),
      usedBy: [user("web", "running", "jd-e12")],
    })
    expect(volumeOwner(v, context)).toMatchObject({
      key: "deployment:12",
      kind: "deployment",
      name: "status-page",
      stack: "jd-e12",
    })
  })

  test("a deployment taken down is still told by its name, from the fleet", () => {
    const v = volume("jd-e14_db", { labels: compose("jd-e14", "db") })
    expect(volumeOwner(v, context)).toMatchObject({
      key: "deployment:14",
      kind: "deployment",
      name: "wiki",
    })
    // One the fleet does not name keeps its compose project's.
    const unknown = volume("jd-e99_db", { labels: compose("jd-e99", "db") })
    expect(volumeOwner(unknown, context)).toMatchObject({ kind: "deployment", name: "jd-e99" })
  })

  test("the dashboard's, a compose project's, a lone container's and nobody's", () => {
    expect(
      volumeOwner(volume("just-dashboard_data", { usedBy: [user("proxy", "running")] }), context),
    ).toMatchObject({ key: "just-dashboard", kind: "dashboard", name: "Just Dashboard" })
    // Before the socket says so, the dashboard's own project is still its.
    expect(
      volumeOwner(
        volume("just-dashboard_caddy", { labels: compose("just-dashboard", "caddy") }),
        context,
      ),
    ).toMatchObject({ kind: "dashboard" })
    expect(
      volumeOwner(volume("shop_db", { usedBy: [user("shop", "running", "shop")] }), context),
    ).toMatchObject({ key: "stack:shop", kind: "stack", name: "shop" })
    expect(
      volumeOwner(volume("minio-data", { usedBy: [user("minio", "running")] }), context),
    ).toMatchObject({ key: "container:minio", kind: "container", container: "minio-id" })
    expect(volumeOwner(volume("scratch"), context)).toMatchObject({ key: "none", kind: "none" })
  })
})

describe("volumeOwner, the cases the list meets less often", () => {
  const staging = {
    key: "deployment:15",
    kind: "deployment",
    name: "shop · Staging",
    stack: "jd-e15",
    project: { id: 6, name: "shop", environmentId: 14 },
  }
  const single = {
    key: "deployment:110",
    kind: "deployment",
    name: "status-page",
    project: { id: 9, name: "status-page", environmentId: 110 },
  }
  const owners = new Map([
    ["stage-id", staging],
    ["jd-e110-r7-id", single],
    [
      "panel-id",
      { key: "just-dashboard", kind: "dashboard", name: "Just Dashboard", stack: "panel" },
    ],
    ["hand-id", { key: "jd-e5", kind: "stack", name: "jd-e5", stack: "jd-e5" }],
    ["shop-id", { key: "shop", kind: "stack", name: "shop", stack: "shop" }],
    ["minio-id", { key: "(standalone)", kind: "standalone", name: "Standalone" }],
  ])
  const context = {
    ownerOfContainer: (id) => owners.get(id),
    environments: new Map([[14, { id: 6, name: "shop", environmentId: 14 }]]),
    others: new Map([
      [15, { project: { id: 6, name: "shop", environmentId: 14 }, name: "Staging" }],
    ]),
    own: new Set(["just-dashboard", "panel"]),
  }

  test("a staging environment's leftover volume is its live ones' owner, by one name", () => {
    const live = volume("jd-e15_db", {
      labels: compose("jd-e15", "db"),
      usedBy: [user("stage", "running", "jd-e15")],
    })
    const left = volume("jd-e15_old", { labels: compose("jd-e15", "old") })
    const a = volumeOwner(live, context)
    const b = volumeOwner(left, context)
    expect(b).toMatchObject({ key: a.key, name: a.name, kind: "deployment" })
    expect(b.project?.id).toBe(6)
  })

  test("a project named jd-e5 by hand is a compose project once its containers say so", () => {
    const v = volume("jd-e5_data", {
      labels: compose("jd-e5", "data"),
      usedBy: [user("hand", "running", "jd-e5")],
    })
    expect(volumeOwner(v, context)).toMatchObject({ key: "stack:jd-e5", kind: "stack" })
    // With no container to ask, the name is all there is to go on.
    const left = volume("jd-e5_old", { labels: compose("jd-e5", "old") })
    expect(volumeOwner(left, context)).toMatchObject({ key: "deployment:5", name: "jd-e5" })
  })

  test("a single container's deployment holds its volume, by the container's labels", () => {
    const v = volume("status-data", { usedBy: [user("jd-e110-r7", "running")] })
    expect(volumeOwner(v, context)).toMatchObject({
      key: "deployment:110",
      kind: "deployment",
      name: "status-page",
    })
  })

  test("the dashboard under another name is the dashboard, by the socket's containers", () => {
    const v = volume("panel_data", {
      labels: compose("panel", "data"),
      usedBy: [user("panel", "running", "panel")],
    })
    expect(volumeOwner(v, context)).toMatchObject({
      key: "just-dashboard",
      kind: "dashboard",
      stack: "panel",
    })
    // Before the socket's first frame nobody says so: the project is its own.
    const early = {
      ...context,
      ownerOfContainer: () => undefined,
      own: new Set(["just-dashboard"]),
    }
    expect(volumeOwner(v, early)).toMatchObject({ key: "stack:panel", kind: "stack" })
  })

  test("a volume two owners mount is the first stack's that mounts it", () => {
    const v = volume("shared", {
      usedBy: [user("minio", "running"), user("shop", "running", "shop")],
    })
    expect(volumeOwner(v, context)).toMatchObject({ key: "stack:shop", kind: "stack" })
  })

  test("a reader the fleet is refused to keeps the compose project's name", () => {
    const reader = {
      ...context,
      environments: new Map(),
      others: new Map(),
      ownerOfContainer: () => undefined,
    }
    const v = volume("jd-e14_db", { labels: compose("jd-e14", "db") })
    expect(volumeOwner(v, reader)).toMatchObject({
      key: "deployment:14",
      kind: "deployment",
      name: "jd-e14",
    })
    expect(volumeOwner(v, reader).project).toBeUndefined()
  })
})

test("a holder that has gone is no filter; one still to be told is kept", () => {
  expect(holderInForce("", ["stack:shop"], false)).toBe("")
  expect(holderInForce("stack:shop", ["none", "stack:shop"], false)).toBe("stack:shop")
  expect(holderInForce("just-dashboard", ["stack:panel"], false)).toBe("")
  expect(holderInForce("just-dashboard", [], true)).toBe("just-dashboard")
})

test("holders are listed by the bytes they hold, nobody last, and the list is cut by them", () => {
  const vols = [
    volume("a", {
      size: 5 * MB,
      labels: compose("shop", "a"),
      usedBy: [user("s", "running", "shop")],
    }),
    volume("b", { size: 9 * MB }),
    volume("c", { size: 3 * MB, labels: compose("gone", "c") }),
    volume("d", {
      size: 4 * MB,
      labels: compose("shop", "d"),
      usedBy: [user("s", "running", "shop")],
    }),
  ]
  const shares = ownerShares(vols, holderOf)
  expect(shares.map((s) => [s.owner.key, s.count, s.size / MB, s.down])).toEqual([
    ["stack:shop", 2, 9, false],
    // A stack nothing of mounts its volumes is down, as the group's head says.
    ["stack:gone", 1, 3, true],
    ["none", 1, 9, false],
  ])
  const groups = groupByOwner([vols[3], vols[1], vols[0]], shares, holderOf)
  expect(groups.map((g) => [g.share.owner.key, g.rows.map((v) => v.name)])).toEqual([
    ["stack:shop", ["d", "a"]],
    ["none", ["b"]],
  ])
})

test("deleting a volume that mounts a folder or a share keeps what it mounts", () => {
  expect(deleteKeepsFiles({ driver: "local" })).toBe(false)
  expect(deleteKeepsFiles({ driver: "local", mountType: "bind" })).toBe(true)
  expect(deleteKeepsFiles({ driver: "local", mountType: "cifs" })).toBe(true)
  expect(deleteKeepsFiles({ driver: "local", mountType: "custom" })).toBe(true)
  // Memory is gone with the mount; another driver's delete is not promised.
  expect(deleteKeepsFiles({ driver: "local", mountType: "tmpfs" })).toBe(false)
  expect(deleteKeepsFiles({ driver: "rclone" })).toBe(false)
})

test("only a volume nothing mounts can be chosen to be deleted", () => {
  expect(deletable(volume("a"))).toBe(true)
  expect(deletable(volume("b", { usedBy: [user("n8n", "exited")] }))).toBe(false)
  expect(storedIn([volume("a", { size: 2 * MB }), volume("b", { size: -1 })])).toBe(2 * MB)
})

test("a volume is drawn as what mounts it, or as what its stack and name say", () => {
  const products = new Map([
    ["db-id", "postgresql"],
    ["app-id", "docker"],
  ])
  expect(
    volumeProduct(
      volume("x", { usedBy: [user("app", "running"), user("db", "running")] }),
      products,
    ),
  ).toBe("postgresql")
  expect(
    volumeProduct(volume("nextcloud_db", { labels: compose("nextcloud", "db") }), products),
  ).toBe("nextcloud")
  expect(volumeProduct(volume("redis-cache"), products)).toBe("redis")
  // Two letters of a suffix are not a language.
  expect(volumeProduct(volume("app_r"), products)).toBeUndefined()
  expect(volumeProduct(volume("d".repeat(64)), products)).toBeUndefined()
})

test("a driver option is shown without the password a CIFS mount carries", () => {
  expect(redactOption("o", "addr=10.0.0.5,username=backup,password=hunter2,vers=3.0")).toBe(
    "addr=10.0.0.5,username=backup,password=••••••,vers=3.0",
  )
  expect(redactOption("o", "addr=10.0.0.2,rw")).toBe("addr=10.0.0.2,rw")
  expect(redactOption("device", "//nas/share")).toBe("//nas/share")
  expect(redactOption("secret", "abc")).toBe("••••••")
})

test("a volume's page is addressed by its name, and a view other than the first by ?tab=", () => {
  expect(volumeHref("shop_pgdata")).toBe("/docker/volumes/shop_pgdata")
  expect(volumeHref("shop_pgdata", "files")).toBe("/docker/volumes/shop_pgdata")
  expect(volumeHref("shop_pgdata", "mounts")).toBe("/docker/volumes/shop_pgdata?tab=mounts")
  expect(volumeHref("odd name/x")).toBe("/docker/volumes/odd%20name%2Fx")
})

test("a row names every container that fits its lines, else one fewer and a count", () => {
  expect(mountLines(["a"])).toEqual({ shown: ["a"], more: 0 })
  expect(mountLines(["a", "b"])).toEqual({ shown: ["a", "b"], more: 0 })
  // Three in two lines: the second line is the count, so the row is no taller.
  expect(mountLines(["a", "b", "c"])).toEqual({ shown: ["a"], more: 2 })
  expect(mountLines(["a", "b", "c", "d"], 3)).toEqual({ shown: ["a", "b"], more: 2 })
  expect(mountLines([])).toEqual({ shown: [], more: 0 })
})

test("what nothing mounts is said as what a prune does to it", () => {
  expect(standingWords(volume("a", { usedBy: [user("c", "running")] }))).toEqual({
    word: "in use",
    warning: false,
  })
  expect(standingWords(volume("a", { usedBy: [user("c", "exited")] }))).toEqual({
    word: "stopped",
    warning: false,
  })
  expect(standingWords(volume("a"))).toEqual({ word: "prune deletes it", warning: true })
  expect(standingWords(volume("a"), false).word).toBe("prune deletes")
  // A CIFS mount nothing uses is not mounted, and a prune leaves it alone.
  expect(standingWords(volume("nas", { extra: { mountType: "cifs" } }))).toEqual({
    word: "not mounted",
    warning: false,
  })
})

test("an anonymous volume is its first twelve characters in a row", () => {
  const hash = "3f9ad2c81e7b4f60a5d29c3e8b7f1a04d6e2c95b8a7f3d1e0c4b6a92f8e5d7c1"
  expect(shortName(volume(hash))).toBe("3f9ad2c81e7b")
  expect(shortName(volume("shop_pgdata"))).toBe("shop_pgdata")
})

test("the rail's caption says how many it lists and by what", () => {
  const sort = { key: "size", desc: true }
  expect(railCaption({ total: 16, shown: 16, narrowed: [], sort })).toBe(
    "16 volumes · largest first",
  )
  expect(railCaption({ total: 1, shown: 1, narrowed: [], sort })).toBe("1 volume · largest first")
  expect(railCaption({ total: 16, shown: 3, narrowed: ["shop"], sort })).toBe("3 of 16 · shop")
  // A search alone narrows the count and keeps the order's words.
  expect(
    railCaption({ total: 16, shown: 2, narrowed: [], sort: { key: "name", desc: false } }),
  ).toBe("2 of 16 · by name")
  expect(railCaption({ total: 16, shown: 5, narrowed: ["not mounted", "nextcloud"], sort })).toBe(
    "5 of 16 · not mounted, nextcloud",
  )
})
