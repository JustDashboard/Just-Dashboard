import { describe, expect, test } from "bun:test"
import {
  backable,
  backupOf,
  backupsHref,
  deletable,
  holderOf,
  holderWords,
  holders,
  isAnonymous,
  mountLines,
  prunable,
  pruneGroups,
  pruneShare,
  pruneSurprise,
  railCaption,
  redactOption,
  shortName,
  sizeReading,
  splitName,
  standing,
  standingWords,
  visibleVolumes,
  volumeHref,
  volumeProduct,
  volumeState,
  volumeTint,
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
    standing: "",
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

  test("the band narrows to a holder or a standing", () => {
    expect(names({ holder: "stack:gone" })).toEqual(["gone_db"])
    expect(names({ standing: "anonymous" })).toEqual(["cccccccc"])
  })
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

describe("volumeState", () => {
  test("in use names the one container, or counts them and how many are up", () => {
    const one = volumeState(volume("minio-data", { usedBy: [user("minio", "running")] }))
    expect(one).toMatchObject({
      key: "running",
      word: "In use",
      detail: "by minio",
      warning: false,
    })
    const two = volumeState(
      volume("shop_uploads", { usedBy: [user("web", "running"), user("worker", "running")] }),
    )
    expect(two.detail).toBe("by 2 containers")
    const part = volumeState(
      volume("shop_uploads", { usedBy: [user("web", "running"), user("worker", "exited")] }),
    )
    expect(part.detail).toBe("1 of 2 containers up")
  })

  test("a stopped container's volume is held, and a reclaim leaves it alone", () => {
    const held = volumeState(volume("n8n_data", { usedBy: [user("n8n", "exited")] }))
    expect(held).toMatchObject({ key: "stopped", word: "Stopped", detail: "n8n is stopped" })
    expect(held.warning).toBe(false)
    expect(held.title).toMatch(/leaves it alone/)
  })

  test("what a prune deletes is Unused, in amber, with why nothing mounts it", () => {
    const left = volumeState(volume("nextcloud_db", { labels: compose("nextcloud", "db") }))
    expect(left).toMatchObject({ key: "unused", word: "Unused", detail: "nextcloud is down" })
    expect(left.warning).toBe(true)
    const hash = "3f9ad2c81e7b4f60a5d29c3e8b7f1a04d6e2c95b8a7f3d1e0c4b6a92f8e5d7c1"
    expect(volumeState(volume(hash)).detail).toBe("its container was removed")
    expect(volumeState(volume("scratch")).detail).toBe("nothing mounts it")
  })

  test("a volume another filesystem backs is not mounted, and kept", () => {
    const nas = volumeState(volume("nas", { extra: { mountType: "cifs" } }))
    expect(nas).toMatchObject({ key: "kept", word: "Not mounted", warning: false })
    const plugin = volumeState(volume("media", { extra: { driver: "rclone" } }))
    expect(plugin.key).toBe("kept")
  })
})

test("a reclaim's list is grouped by the stack that left it, stacks first, largest first", () => {
  const hash = "3f9ad2c81e7b4f60a5d29c3e8b7f1a04d6e2c95b8a7f3d1e0c4b6a92f8e5d7c1"
  const groups = pruneGroups([
    volume("scratch", { size: 0 }),
    volume(hash, { size: 210 * MB }),
    volume("nextcloud_html", { size: 840 * MB, labels: compose("nextcloud", "html") }),
    volume("nextcloud_db", { size: 1900 * MB, labels: compose("nextcloud", "db") }),
  ])
  expect(groups.map((g) => g.holder.name)).toEqual(["nextcloud", "Nothing"])
  expect(groups[0].volumes.map((v) => v.name)).toEqual(["nextcloud_db", "nextcloud_html"])
  expect(groups[0].size).toBe(2740 * MB)
  expect(groups[1].volumes.map((v) => v.name)).toEqual([hash, "scratch"])
})

test("a bulk Delete reaches only what nothing mounts, running or stopped", () => {
  expect(deletable(volume("scratch"))).toBe(true)
  expect(deletable(volume("n8n_data", { usedBy: [user("n8n", "exited")] }))).toBe(false)
  expect(deletable(volume("db", { usedBy: [user("db", "running")] }))).toBe(false)
})

test("a bulk Back up leaves out what a running job covers and what another filesystem backs", () => {
  const protectedOne = { state: "protected", jobs: [] }
  const paused = { state: "paused", jobs: [] }
  expect(backable(volume("a"), undefined)).toBe(true)
  expect(backable(volume("a"), { state: "none", jobs: [] })).toBe(true)
  expect(backable(volume("a"), paused)).toBe(true)
  expect(backable(volume("a"), protectedOne)).toBe(false)
  expect(backable(volume("nas", { extra: { mountType: "cifs" } }), undefined)).toBe(false)
  expect(backable(volume("media", { extra: { driver: "rclone" } }), undefined)).toBe(false)
})

test("the Backups form is sent every path, one source each", () => {
  expect(
    backupsHref(["/var/lib/docker/volumes/a/_data", "/var/lib/docker/volumes/b c/_data"]),
  ).toBe(
    "/backups?source=%2Fvar%2Flib%2Fdocker%2Fvolumes%2Fa%2F_data&source=%2Fvar%2Flib%2Fdocker%2Fvolumes%2Fb+c%2F_data",
  )
  const back = new URL(`https://x${backupsHref(["/a", "/b"])}`).searchParams.getAll("source")
  expect(back).toEqual(["/a", "/b"])
})

test("a volume's tile takes its holder's hue, and a hash or a volume nothing holds keeps none", () => {
  const stack = volumeTint(volume("shop_pgdata", { labels: compose("shop", "pgdata") }))
  expect(stack).toMatch(/^var\(--tag-/)
  // One stack, one hue, whichever of its volumes it is.
  expect(volumeTint(volume("shop_redis", { labels: compose("shop", "redis") }))).toBe(stack)
  expect(volumeTint(volume("minio-data", { usedBy: [user("minio", "running")] }))).toMatch(
    /^var\(--tag-/,
  )
  expect(volumeTint(volume("scratch"))).toBeUndefined()
  const hash = "3f9ad2c81e7b4f60a5d29c3e8b7f1a04d6e2c95b8a7f3d1e0c4b6a92f8e5d7c1"
  expect(volumeTint(volume(hash, { usedBy: [user("x", "running")] }))).toBeUndefined()
  // No red or amber: a hue is a name, not a state.
  for (const name of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
    expect(volumeTint(volume(name, { usedBy: [user(name, "running")] }))).not.toMatch(/red|amber/)
  }
})

test("a holder nothing names is said as what it is", () => {
  expect(holderWords({ kind: "none", name: "Nothing" })).toBe("Nothing mounts them")
  expect(holderWords({ kind: "stack", name: "shop" })).toBe("shop")
})
