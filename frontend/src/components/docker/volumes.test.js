import { describe, expect, test } from "bun:test"
import { emptyMountpointWhy, whyTitle } from "@/components/backups/shared"
import { answers } from "@/lib/answers"
import { get } from "@/lib/api"
import { readerSignal } from "@/lib/shared-reads"
import { prepareVolumeDeletion, pruneProblem, pruneReviewedVolumes } from "./volume-deletion"
import {
  backUpFolder,
  backupOf,
  deletable,
  deleteKeepsFiles,
  groupByOwner,
  holderInForce,
  holderOf,
  holders,
  inShow,
  isAnonymous,
  mountLines,
  ownerShares,
  prunable,
  pruneShare,
  pruneSurprise,
  redactOption,
  shortName,
  sizeReading,
  splitName,
  standing,
  standingWords,
  storedIn,
  visibleVolumes,
  volumeBackupPath,
  volumeDeletion,
  volumeFilesRoot,
  volumeHref,
  volumeKeptElsewhere,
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
  const active = {
    jobId: 1,
    jobName: "Nightly",
    enabled: true,
    state: "backed_up",
    lastBackupAt: "2026-10-08T00:00:00Z",
  }
  expect(
    backupOf({
      ...base,
      coveredBy: [active],
      protected: true,
      lastBackupAt: "2026-10-08T00:00:00Z",
    }),
  ).toEqual({
    state: "protected",
    jobs: [active],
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
  const configured = { ...active, state: "configured", lastBackupAt: undefined }
  expect(backupOf({ ...base, coveredBy: [configured], protected: false })).toMatchObject({
    state: "configured",
    word: "configured",
  })
  expect(
    backupOf({ ...base, coveredBy: [{ ...active, state: "overdue" }], protected: false }).word,
  ).toBe("backup overdue")
  expect(backupOf(undefined)).toBeUndefined()
})

test("backupOf says a volume kept where no backup here reaches, with no jobs", () => {
  const base = { kind: "volume", id: "v", name: "v", suggest: { name: "v", sources: null } }
  expect(backupOf({ ...base, coveredBy: [], protected: false, elsewhere: "share" })).toEqual({
    state: "elsewhere",
    jobs: [],
    kept: "share",
  })
  expect(backupOf({ ...base, coveredBy: [], protected: false, elsewhere: "memory" }).kept).toBe(
    "memory",
  )
})

test("backupOf names a job that takes only the volume's empty mountpoint, for the hover", () => {
  const base = { kind: "volume", id: "v", name: "v", suggest: { name: "v", sources: [] } }
  const emptyBy = [{ jobId: 3, jobName: "Volume photos", enabled: true }]
  expect(backupOf({ ...base, coveredBy: [], protected: false, emptyBy })).toEqual({
    state: "none",
    jobs: [],
    emptyBy: ["Volume photos"],
  })
  expect(
    backupOf({ ...base, coveredBy: [], protected: false, elsewhere: "share", emptyBy }).emptyBy,
  ).toEqual(["Volume photos"])
  expect(backupOf({ ...base, coveredBy: [], protected: false }).emptyBy).toBeUndefined()
  expect(emptyMountpointWhy(["Volume photos"])).toBe(
    "The backup Volume photos takes its mountpoint, an empty folder while no container uses it.",
  )
  expect(emptyMountpointWhy(["A", "B", "C"])).toStartWith(
    "The backups A, B and C take its mountpoint",
  )
  expect(emptyMountpointWhy([])).toBeUndefined()
  expect(whyTitle(undefined, undefined)).toBeUndefined()
  expect(whyTitle("Kept on a share.", undefined, "B takes it.")).toBe(
    "Kept on a share. B takes it.",
  )
})

describe("backing a volume up", () => {
  const at = (name) => `/var/lib/docker/volumes/${name}/_data`
  const plain = volume("shop_uploads", { extra: { dataPath: at("shop_uploads") } })
  const bound = volume("media", { extra: { mountType: "bind", dataPath: "/srv/media" } })
  const share = volume("media_share", { extra: { mountType: "nfs", elsewhere: "share" } })
  const memory = volume("cache_tmp", { extra: { mountType: "tmpfs", elsewhere: "memory" } })
  const plugin = volume("cloud", { extra: { driver: "example/s3fs", elsewhere: "driver" } })
  const none = { state: "none", jobs: [] }

  test("takes a plain volume from its mountpoint and a bind volume from the folder it binds", () => {
    expect(volumeBackupPath(plain)).toBe(at("shop_uploads"))
    expect(volumeBackupPath(bound)).toBe("/srv/media")
    // A server that does not send dataPath: a plain one's files are its mountpoint's.
    expect(volumeBackupPath(volume("old"))).toBe(at("old"))
  })

  test("takes nothing from a share, memory or another driver, whose mountpoint is empty while nothing runs", () => {
    for (const kept of [share, memory, plugin]) expect(volumeBackupPath(kept)).toBeUndefined()
    // Read from the mount type where the server does not say.
    for (const mountType of ["nfs", "cifs", "tmpfs", "ext4", "custom"])
      expect(volumeBackupPath(volume("x", { extra: { mountType } }))).toBeUndefined()
    expect(volumeBackupPath(volume("x", { extra: { driver: "rclone" } }))).toBeUndefined()
  })

  test("says where the files are kept, as the server says or read from the mount", () => {
    expect(volumeKeptElsewhere(plain)).toBeUndefined()
    expect(volumeKeptElsewhere(bound)).toBeUndefined()
    expect(volumeKeptElsewhere(volume("old"))).toBeUndefined()
    expect(volumeKeptElsewhere(share)).toBe("share")
    expect(volumeKeptElsewhere(memory)).toBe("memory")
    expect(volumeKeptElsewhere(plugin)).toBe("driver")
    const read = (extra) => volumeKeptElsewhere(volume("x", { extra }))
    expect(read({ mountType: "nfs4" })).toBe("share")
    expect(read({ mountType: "cifs" })).toBe("share")
    expect(read({ mountType: "tmpfs" })).toBe("memory")
    expect(read({ mountType: "ext4" })).toBe("mount")
    expect(read({ mountType: "bind" })).toBe("mount")
    expect(read({ driver: "rclone" })).toBe("driver")
  })

  test("Back up… hands the Backups form the folder, and is not offered where no folder holds the files", () => {
    expect(backUpFolder(plain, none)).toBe(at("shop_uploads"))
    expect(backUpFolder(bound, none)).toBe("/srv/media")
    // Before the coverage has answered, or where it may not be read.
    expect(backUpFolder(bound, undefined)).toBe("/srv/media")
    expect(backUpFolder(bound, { state: "paused", jobs: [] })).toBe("/srv/media")
    expect(backUpFolder(bound, { state: "protected", jobs: [] })).toBeUndefined()
    expect(backUpFolder(bound, { state: "configured", jobs: [] })).toBeUndefined()
    for (const kept of [share, memory, plugin]) {
      expect(backUpFolder(kept, none)).toBeUndefined()
      expect(backUpFolder(kept, undefined)).toBeUndefined()
    }
    expect(backUpFolder(plain, { state: "elsewhere", jobs: [], kept: "share" })).toBeUndefined()
  })

  test("a volume kept elsewhere is not among the not backed up", () => {
    expect(inShow(share, "unprotected", { state: "elsewhere", jobs: [], kept: "share" })).toBe(
      false,
    )
    expect(inShow(bound, "unprotected", none)).toBe(true)
    expect(inShow(bound, "unprotected", { state: "protected", jobs: [] })).toBe(false)
  })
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
  expect(deletable(volume("c", { extra: { usersUnread: true } }))).toBe(false)
  expect(deletable(volume("d", { createdAt: "" }))).toBe(false)
  expect(storedIn([volume("a", { size: 2 * MB }), volume("b", { size: -1 })])).toBe(2 * MB)
})

test("reclaim cannot act on an unread mount or a different set of unused volumes", async () => {
  const first = volume("archive")
  const second = volume("db")
  const unread = { ...second, usersUnread: true }
  const mounted = { ...second, usedBy: [user("db", "exited")] }
  expect(prunable(unread)).toBe(false)
  expect(standingWords(unread).word).toBe("mounts not read")
  expect(pruneProblem([first], [first, mounted])).toBeUndefined()
  expect(pruneProblem([first], [first, unread])).toContain("mounted")
  expect(pruneProblem([first], [first, second])).toContain("changed")
  expect(pruneProblem([first, second], [first, mounted])).toContain("changed")
  expect(pruneProblem([first], [{ ...first, createdAt: "" }])).toContain("identify")
  const real = globalThis.fetch
  const sent = []
  let listed = [first, { ...second, createdAt: "2026-11-18T10:00:00Z" }]
  try {
    globalThis.fetch = async (url, options) => {
      if (options.method === "GET") return Response.json(listed)
      sent.push([options.method, url, options.body])
      return Response.json({ items: ["archive", "db"], spaceReclaimed: 0 })
    }
    await expect(pruneReviewedVolumes([first, second])).rejects.toThrow("changed")
    expect(sent).toEqual([])
    listed = [second, { ...first, size: 15 }]
    await pruneReviewedVolumes([first, second])
    expect(sent).toEqual([["POST", "/api/v1/docker/volumes/prune", undefined]])
  } finally {
    globalThis.fetch = real
    answers.forget()
  }
})

test("a deletion includes only the named volumes still known to be free", () => {
  const asked = ["lost", "busy", "unread", "free"].map((name) => volume(name))
  const free = volume("free", { size: 14 * MB })
  const listed = [
    free,
    volume("busy", { usedBy: [user("db", "exited")] }),
    volume("unread", { extra: { usersUnread: true } }),
    volume("new"),
  ]
  const now = volumeDeletion(asked, listed)
  expect(now.apply).toEqual([free])
  expect(now.skipped).toHaveLength(3)
  expect(now.comesTo).toBeUndefined()
  expect(volumeDeletion(asked, listed.slice(1)).apply).toEqual([])
})

test("a replacement that would lose files needs another look even at the same size and count", () => {
  const share = (name) => volume(name, { extra: { mountType: "cifs" } })
  const asked = [share("a"), share("b")]
  const first = volumeDeletion(asked, [volume("a"), share("b")])
  const other = volumeDeletion(asked, [share("a"), volume("b")])
  expect(first.comesTo).toBeDefined()
  expect(other.comesTo).not.toBe(first.comesTo)
  expect(volumeDeletion(asked, [share("b"), volume("a")]).comesTo).toBe(first.comesTo)
  expect(volumeDeletion(asked, [share("a")]).comesTo).toBeUndefined()
  const madeAgain = volume("a", { createdAt: "2026-11-18T10:00:00Z" })
  expect(volumeDeletion([volume("a")], [madeAgain]).comesTo).toBeDefined()
  expect(volumeDeletion([volume("a")], [share("a")]).comesTo).toBeDefined()
  expect(volumeDeletion([share("a")], [{ ...share("a"), dataPath: "/new" }]).comesTo).toBeDefined()
  expect(volumeDeletion([volume("a")], [volume("a", { createdAt: "" })]).apply).toEqual([])
})

for (const fromList of [false, true])
  for (const status of [200, 410])
    test(`a later ${fromList ? "list" : "inspect"} poll (${status}) supersedes a delayed deletion check`, async () => {
      const before = volume("archive")
      const after = volume("archive", { createdAt: "2026-11-18T10:00:00Z" })
      const original = globalThis.fetch
      const started = Promise.withResolvers()
      const delayed = Promise.withResolvers()
      const path = fromList ? "/docker/volumes/" : "/docker/volumes/archive"
      const body = (v) => (fromList ? [v] : v)
      const sent = []
      let refreshes = 0
      try {
        answers.forget()
        globalThis.fetch = async (url, options) => {
          sent.push([options.method ?? "GET", url])
          if (sent.length === 1) {
            started.resolve()
            return delayed.promise
          }
          if (options.method === "DELETE") return new Response(null, { status: 204 })
          return status === 200
            ? Response.json(body(after))
            : Response.json({ error: { code: "gone", message: "Gone" } }, { status })
        }
        const deleting = prepareVolumeDeletion([before], () => refreshes++, fromList).then(
          (remove) => remove(before),
        )
        await started.promise
        const { signal } = new AbortController()
        readerSignal(signal, { size: 0 })
        const poll = get(path, undefined, signal)
        if (status === 200) expect(await poll).toEqual(body(after))
        else await expect(poll).rejects.toThrow("Gone")
        delayed.resolve(Response.json(body(before)))
        await expect(deleting).rejects.toThrow()
        expect(sent).toEqual([
          ["GET", "/api/v1" + path],
          ["GET", "/api/v1" + path],
        ])
        expect(refreshes).toBe(1)
      } finally {
        delayed.resolve(Response.json(body(before)))
        globalThis.fetch = original
        answers.forget()
      }
    })

test("a deletion sends the reviewed identity alone and refreshes on a last-moment conflict", async () => {
  const name = "archive"
  const row = volume(name, {
    extra: {
      mountType: "bind",
      dataPath: "/srv/archive",
      options: { o: "do-not-send" },
    },
  })
  const real = globalThis.fetch
  const sent = []
  let refreshes = 0
  try {
    globalThis.fetch = async (_, options) => {
      if (options.method === "GET") return Response.json(row)
      sent.push(JSON.parse(options.body))
      return Response.json(
        { error: { code: "volume_changed", message: "Changed" } },
        { status: 409 },
      )
    }
    const remove = await prepareVolumeDeletion([row], () => refreshes++)
    await expect(remove(row)).rejects.toThrow("Changed")
    expect(refreshes).toBe(1)
    expect(sent).toEqual([
      {
        expected: {
          name,
          driver: "local",
          createdAt: row.createdAt,
          scope: row.scope,
          mountType: "bind",
          mountpoint: row.mountpoint,
          dataPath: "/srv/archive",
        },
      },
    ])
  } finally {
    globalThis.fetch = real
    answers.forget()
  }
})

test("a delayed retry cannot adopt a new volume under the reviewed name", async () => {
  const real = globalThis.fetch
  const row = volume("archive")
  const original = row.createdAt
  const sent = []
  let refreshes = 0
  try {
    globalThis.fetch = async (_, options) => {
      if (options.method === "GET") return Response.json(row)
      sent.push(JSON.parse(options.body).expected.createdAt)
      return Response.json({ error: { code: "rate_limit", message: "Wait" } }, { status: 429 })
    }
    const remove = await prepareVolumeDeletion([row], () => refreshes++)
    await expect(remove(volume("other"))).rejects.toThrow("volumes changed")
    await expect(remove(row)).rejects.toThrow("Wait")
    row.createdAt = "2026-11-18T10:00:00Z"
    await expect(remove(row)).rejects.toThrow("volumes changed")
    expect(sent).toEqual([original])
    expect(refreshes).toBe(1)
  } finally {
    globalThis.fetch = real
    answers.forget()
  }
})

test("the first deletion checks every name, and a later one checks for a replacement again", async () => {
  const first = volume("a")
  const next = volume("b")
  let listed = [first, { ...next, usedBy: [user("db", "running")] }]
  let refreshes = 0
  const refresh = () => refreshes++
  const deleted = []
  const real = globalThis.fetch
  try {
    globalThis.fetch = async (url, options) => {
      if (options.method === "DELETE") {
        deleted.push(url)
        return new Response(null, { status: 204 })
      }
      return Response.json(url.endsWith("/") ? listed : listed.find((v) => url.endsWith(v.name)))
    }
    await expect(prepareVolumeDeletion([first, next], refresh)).rejects.toThrow("volumes changed")
    expect(deleted).toEqual([])
    listed = [first, next]
    const remove = await prepareVolumeDeletion(listed, refresh)
    await remove(first)
    listed = [volume("b", { createdAt: "2026-11-18T10:00:00Z" })]
    await expect(remove(next)).rejects.toThrow("volumes changed")
    expect(deleted).toEqual(["/api/v1/docker/volumes/a"])
    expect(refreshes).toBe(2)
    const another = await prepareVolumeDeletion(listed, refresh)
    answers.forget()
    await expect(another(listed[0])).rejects.toThrow("session changed")
    expect(deleted).toHaveLength(1)
  } finally {
    globalThis.fetch = real
    answers.forget()
  }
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

test("a driver option is shown without the credential each real shape carries", () => {
  const M = "••••••••••••"
  // CIFS: the password among the mount flags, the rest kept.
  expect(redactOption("o", "addr=192.0.2.10,username=backup,password=hunter2,vers=3.0")).toBe(
    `addr=192.0.2.10,username=backup,password=${M},vers=3.0`,
  )
  expect(redactOption("o", "addr=192.0.2.10,user=backup,pass=hunter2")).toBe(
    `addr=192.0.2.10,user=backup,pass=${M}`,
  )
  expect(redactOption("o", "PASSWORD=Hunter2")).toBe(`PASSWORD=${M}`)
  // A credentials file, a Ceph secret, a token: each part named for one.
  expect(redactOption("o", "credentials=/root/.smbcred,uid=1000")).toBe(`credentials=${M},uid=1000`)
  expect(redactOption("o", "name=admin,secret=AQBx")).toBe(`name=admin,secret=${M}`)
  expect(redactOption("o", "token=abc,rw")).toBe(`token=${M},rw`)
  // SSHFS: a key's path and a flag that reads the password from stdin carry none.
  expect(redactOption("o", "IdentityFile=/root/.ssh/id_ed25519,password_stdin,allow_other")).toBe(
    "IdentityFile=/root/.ssh/id_ed25519,password_stdin,allow_other",
  )
  // A plugin's option named for a password is withheld whole; a URL's password in place.
  expect(redactOption("sftp-pass", "abc")).toBe(M)
  expect(redactOption("secret", "abc")).toBe(M)
  expect(redactOption("remote", "https://backup:hunter2@dav.example.com/files")).toBe(
    `https://backup:${M}@dav.example.com/files`,
  )
  expect(redactOption("o", "addr=192.0.2.2,rw")).toBe("addr=192.0.2.2,rw")
  expect(redactOption("device", "//192.0.2.10/share")).toBe("//192.0.2.10/share")
  // What the server already withheld is left as it sent it.
  expect(redactOption("o", "password=••• hidden")).toBe("password=••• hidden")
})

test("a driver option is masked in linear time, however long", () => {
  const long = "password=x,".repeat(100_000)
  const started = performance.now()
  const out = redactOption("o", long)
  expect(performance.now() - started).toBeLessThan(2000)
  expect(out).not.toContain("password=x,")
  const plain = "a".repeat(500_000) + "=" + ",".repeat(500_000)
  const again = performance.now()
  redactOption("o", plain)
  expect(performance.now() - again).toBeLessThan(2000)
})

test("a volume's page is addressed by its name, and a view other than the first by ?tab=", () => {
  expect(volumeHref("shop_pgdata")).toBe("/docker/volumes/shop_pgdata")
  expect(volumeHref("shop_pgdata", "overview")).toBe("/docker/volumes/shop_pgdata")
  expect(volumeHref("shop_pgdata", "files")).toBe("/docker/volumes/shop_pgdata?tab=files")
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

describe("volumeFilesRoot", () => {
  const at = (name) => `/var/lib/docker/volumes/${name}/_data`

  test("a plain local volume opens its mountpoint, with nothing to explain", () => {
    expect(
      volumeFilesRoot(volume("shop_uploads", { extra: { dataPath: at("shop_uploads") } })),
    ).toEqual({
      path: at("shop_uploads"),
    })
    // A server that does not send where the files are: a plain one's are its mountpoint's.
    expect(volumeFilesRoot(volume("shop_uploads"))).toEqual({ path: at("shop_uploads") })
  })

  test("a bind volume opens the folder it binds, whoever is running, and says why on hover", () => {
    const bound = volume("media", { extra: { mountType: "bind", dataPath: "/srv/media" } })
    const root = volumeFilesRoot(bound)
    expect(root.path).toBe("/srv/media")
    expect(root.why).toContain("binds this folder")
  })

  test("a share opens its mountpoint only while a container that uses it is up", () => {
    const share = (state) =>
      volume("nas-backups", {
        usedBy: state ? [user("restic", state)] : [],
        extra: { mountType: "cifs" },
      })
    for (const state of ["running", "paused", "restarting"]) {
      const root = volumeFilesRoot(share(state))
      expect(root.path).toBe(at("nas-backups"))
      expect(root.why).toContain("takes it off when the last one stops")
    }
    for (const state of [undefined, "exited", "created"]) {
      const root = volumeFilesRoot(share(state))
      expect(root.path).toBeNull()
      expect(root.sentence).toBe("The SMB share is here only while a container uses it.")
      expect(root.why).toContain("nothing is listed rather than an empty folder")
    }
    const nfs = volumeFilesRoot(volume("exports", { extra: { mountType: "nfs" } }))
    expect(nfs.sentence).toBe("The NFS share is here only while a container uses it.")
    const odd = volumeFilesRoot(volume("block", { extra: { mountType: "ext4" } }))
    expect(odd.sentence).toBe("The ext4 mount is here only while a container uses it.")
  })

  test("a bind the server could not place is opened as a share is: while a container uses it", () => {
    const relative = volume("rel", { extra: { mountType: "bind" } })
    expect(volumeFilesRoot(relative).path).toBeNull()
    expect(volumeFilesRoot(relative).sentence).toBe(
      "The bound folder is here only while a container uses it.",
    )
  })

  test("another driver's volume opens while used, says who keeps it when not, and is never offered without a mountpoint", () => {
    const plugin = (state, mountpoint = "/var/lib/docker/plugins/abc/propagated-mount/media") =>
      volume("media", {
        usedBy: state ? [user("jellyfin", state)] : [],
        extra: { driver: "rclone", mountpoint },
      })
    expect(volumeFilesRoot(plugin("running")).path).toBe(
      "/var/lib/docker/plugins/abc/propagated-mount/media",
    )
    expect(volumeFilesRoot(plugin("running")).why).toContain("rclone plugin")
    expect(volumeFilesRoot(plugin("exited")).sentence).toBe(
      "rclone keeps this volume: its files are here only while a container uses it.",
    )
    expect(volumeFilesRoot(plugin("running", ""))).toBeUndefined()
    expect(volumeFilesRoot(plugin(undefined, ""))).toBeUndefined()
  })
})
