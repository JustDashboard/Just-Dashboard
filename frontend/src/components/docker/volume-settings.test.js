import { describe, expect, test } from "bun:test"
import { volumeEntries, volumeEntryFor, volumeExcerpt } from "./container-settings"
import { BOOKKEEPING, maskPairs, maskVolumeInspect, mountWords } from "./volume-settings"
import { MASK } from "./inspect"

const COMPOSE = `name: shop
services:
  db:
    image: postgres:16
    volumes:
      - pgdata:/var/lib/postgresql/data
      - media:/media
volumes:
  # The database's files.
  pgdata:
  media:
    driver: local
    driver_opts:
      type: nfs
      o: "addr=192.0.2.10,rw,nfsvers=4"
      device: ":/exports/media"
      name: not-the-volume
    labels:
      com.example.team: data

  shared: &external
    external: true
    name: "backups-shared"
  legacy:
    external:
      name: old-uploads
  "quoted": {}
  cache:
    external: false
    name: shop-cache   # its own name, not shop_cache

networks:
  default:
    name: shop
`

describe("volumeExcerpt", () => {
  test("a key with no body is its one line, at the file's line number", () => {
    const pgdata = volumeExcerpt(COMPOSE, "pgdata")
    expect(pgdata).toEqual({
      key: "pgdata",
      lines: ["  pgdata:"],
      start: 10,
      external: false,
    })
  })

  test("a block with driver_opts runs to its last line; a name under driver_opts is not its own", () => {
    const media = volumeExcerpt(COMPOSE, "media")
    expect(media?.start).toBe(11)
    expect(media?.lines[0]).toBe("  media:")
    expect(media?.lines.at(-1)).toBe("      com.example.team: data")
    expect(media?.lines).toHaveLength(9)
    expect(media?.name).toBeUndefined()
    expect(media?.external).toBe(false)
  })

  test("external with a name, an anchor on the key, and the old external: {name:} form", () => {
    const shared = volumeExcerpt(COMPOSE, "shared")
    expect(shared?.external).toBe(true)
    expect(shared?.name).toBe("backups-shared")
    expect(shared?.lines).toEqual([
      "  shared: &external",
      "    external: true",
      '    name: "backups-shared"',
    ])
    const legacy = volumeExcerpt(COMPOSE, "legacy")
    expect(legacy?.external).toBe(true)
    expect(legacy?.name).toBe("old-uploads")
  })

  test("name: overrides the key; a comment after it is not part of it", () => {
    const cache = volumeExcerpt(COMPOSE, "cache")
    expect(cache?.external).toBe(false)
    expect(cache?.name).toBe("shop-cache")
    // The blank line and the networks after it are not its.
    expect(cache?.lines.at(-1)).toBe("    name: shop-cache   # its own name, not shop_cache")
  })

  test("a quoted key, a key absent from the file, a file without volumes", () => {
    expect(volumeExcerpt(COMPOSE, "quoted")?.lines).toEqual(['  "quoted": {}'])
    expect(volumeExcerpt(COMPOSE, "uploads")).toBeUndefined()
    expect(volumeExcerpt("services:\n  web:\n    image: nginx\n", "pgdata")).toBeUndefined()
    // A service's own `volumes:` list is not the top-level one.
    expect(volumeEntries("services:\n  web:\n    volumes:\n      - a:/a\n")).toEqual([])
  })

  test("every entry in one pass, in order", () => {
    expect(volumeEntries(COMPOSE).map((entry) => entry.key)).toEqual([
      "pgdata",
      "media",
      "shared",
      "legacy",
      "quoted",
      "cache",
    ])
  })

  test("a Docker volume finds its entry by label, by name, or by the name compose made", () => {
    expect(volumeEntryFor(COMPOSE, { name: "shop_media", key: "media" })?.key).toBe("media")
    expect(volumeEntryFor(COMPOSE, { name: "backups-shared" })?.key).toBe("shared")
    expect(volumeEntryFor(COMPOSE, { name: "shop-cache" })?.key).toBe("cache")
    expect(volumeEntryFor(COMPOSE, { name: "shop_pgdata", project: "shop" })?.key).toBe("pgdata")
    expect(volumeEntryFor(COMPOSE, { name: "elsewhere", project: "shop" })).toBeUndefined()
  })

  test("a large file is cut in linear time", () => {
    const big =
      "volumes:\n" +
      Array.from({ length: 50_000 }, (_, i) => `  v${i}:\n    driver: local\n    # note\n`).join("")
    const started = performance.now()
    expect(volumeExcerpt(big, "v49999")?.start).toBe(1 + 49_999 * 3 + 1)
    expect(volumeEntries(big)).toHaveLength(50_000)
    expect(performance.now() - started).toBeLessThan(2000)
    const line = "volumes:\n  v: " + "#".repeat(200_000) + " ".repeat(200_000) + "\n"
    const again = performance.now()
    volumeEntries(line)
    expect(performance.now() - again).toBeLessThan(2000)
  })
})

describe("mountWords", () => {
  test("each local mount as a reader says it", () => {
    expect(
      mountWords("local", {
        type: "nfs",
        o: "addr=192.0.2.10,rw,nfsvers=4",
        device: ":/exports/media",
      }),
    ).toBe("NFS share 192.0.2.10:/exports/media")
    expect(mountWords("local", { type: "nfs4", o: "ro", device: "192.0.2.10:/exports" })).toBe(
      "NFS share 192.0.2.10:/exports, read-only",
    )
    expect(
      mountWords("local", {
        type: "cifs",
        o: "username=u,password=p",
        device: "//192.0.2.10/backups",
      }),
    ).toBe("SMB share //192.0.2.10/backups")
    expect(mountWords("local", { type: "none", o: "bind", device: "/srv/data" })).toBe(
      "bind of /srv/data",
    )
    expect(mountWords("local", { type: "none", o: "rbind,ro", device: "/srv/data" })).toBe(
      "bind of /srv/data, read-only",
    )
    expect(mountWords("local", { type: "tmpfs", o: "size=64m,uid=1000", device: "tmpfs" })).toBe(
      "tmpfs, 64 MB",
    )
    expect(mountWords("local", { type: "tmpfs", o: "size=50%", device: "tmpfs" })).toBe(
      "tmpfs, 50% of memory",
    )
    expect(mountWords("local", { type: "tmpfs", device: "tmpfs" })).toBe("tmpfs")
    expect(mountWords("local", { type: "ext4", device: "/dev/sdb1" })).toBe("ext4 on /dev/sdb1")
  })

  test("a plain volume and another driver's options say nothing", () => {
    expect(mountWords("local", undefined)).toBeUndefined()
    expect(mountWords("local", {})).toBeUndefined()
    expect(mountWords("rclone", { type: "sftp", "sftp-host": "203.0.113.7" })).toBeUndefined()
    expect(mountWords("local", { size: "10G" })).toBeUndefined()
  })
})

describe("masking", () => {
  test("options and labels by the server's rules, counted, the withheld left", () => {
    const read = maskPairs({
      o: "addr=192.0.2.10,username=backup,password=hunter2",
      "sftp-pass": "abc",
      device: "//192.0.2.10/backups",
      done: "password=••• hidden",
    })
    expect(read.masked).toBe(2)
    expect(Object.fromEntries(read.pairs)).toEqual({
      o: `addr=192.0.2.10,username=backup,password=${MASK}`,
      "sftp-pass": MASK,
      device: "//192.0.2.10/backups",
      done: "password=••• hidden",
    })
    expect(maskPairs(null)).toEqual({ pairs: [], masked: 0 })
  })

  test("the inspect document's options, labels and cluster contexts, nothing else", () => {
    const doc = {
      Name: "media",
      Driver: "local",
      Labels: { "com.example.webhook.token": "abc", team: "data" },
      Options: { type: "cifs", o: "password=hunter2" },
      ClusterVolume: {
        Info: { VolumeContext: { token: "x", zone: "a" } },
        PublishStatus: [{ NodeID: "n1", PublishContext: { secret: "y" } }],
      },
    }
    const read = maskVolumeInspect(doc)
    expect(read.masked).toBe(4)
    expect(read.doc.Labels).toEqual({ "com.example.webhook.token": MASK, team: "data" })
    expect(read.doc.Options).toEqual({ type: "cifs", o: `password=${MASK}` })
    expect(read.doc.ClusterVolume.Info.VolumeContext).toEqual({ token: MASK, zone: "a" })
    expect(read.doc.ClusterVolume.PublishStatus[0]).toEqual({
      NodeID: "n1",
      PublishContext: { secret: MASK },
    })
    expect(doc.Options.o).toBe("password=hunter2")
    // What a driver reports is read at every depth, its numbers and lists kept.
    const reported = {
      Name: "remote",
      Status: {
        password: "hunter2",
        endpoint: "https://backup:hunter3@dav.example.com",
        session: { auth: { token: "hunter4" }, retries: 3 },
        hosts: ["203.0.113.7", "//backup:hunter5@nas.example.test/media"],
        // Withheld whole under a key named for a credential, whatever it holds.
        credentials: { user: "backup", key: "hunter6" },
        tokens: ["hunter7"],
        api_key: 482193,
        token_expired: false,
        secret: null,
      },
    }
    const status = maskVolumeInspect(reported)
    expect(status.masked).toBe(7)
    expect(status.doc.Status).toEqual({
      password: MASK,
      endpoint: `https://backup:${MASK}@dav.example.com`,
      session: { auth: { token: MASK }, retries: 3 },
      hosts: ["203.0.113.7", `//backup:${MASK}@nas.example.test/media`],
      credentials: MASK,
      tokens: MASK,
      api_key: MASK,
      token_expired: false,
      secret: null,
    })
    expect(reported.Status.session.auth.token).toBe("hunter4")
    // Nothing to hide is the same document, and a null map stays null.
    const plain = { Name: "pgdata", Labels: null, Options: null }
    expect(maskVolumeInspect(plain)).toEqual({ doc: plain, masked: 0 })
  })

  test("Docker's and Compose's bookkeeping labels are told from a volume's own", () => {
    expect(BOOKKEEPING.test("com.docker.compose.project")).toBe(true)
    expect(BOOKKEEPING.test("com.docker.volume.anonymous")).toBe(true)
    expect(BOOKKEEPING.test("com.example.team")).toBe(false)
    expect(BOOKKEEPING.test("com.docker.volume.anonymous.extra")).toBe(false)
  })
})
