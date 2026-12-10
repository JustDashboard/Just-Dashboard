import { describe, expect, test } from "bun:test"
import {
  backupOf,
  holderOf,
  holders,
  isAnonymous,
  mountLines,
  prunable,
  pruneShare,
  pruneSurprise,
  redactOption,
  shortName,
  sizeReading,
  splitName,
  standing,
  standingWords,
  visibleVolumes,
  volumeFilesRoot,
  volumeHref,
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
