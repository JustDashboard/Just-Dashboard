import { describe, expect, test } from "bun:test"
import {
  isArchive,
  isWithin,
  joinPath,
  mediaKind,
  mountOf,
  numberedName,
  parentOf,
  thumbnailKind,
  thumbnailSrc,
  uniqueName,
} from "./media"

describe("mediaKind", () => {
  test("mirrors the server's inline allowlist by extension", () => {
    expect(mediaKind("photo.JPG")).toBe("image")
    expect(mediaKind("icon.svg")).toBe("image")
    expect(mediaKind("clip.webm")).toBe("video")
    expect(mediaKind("song.flac")).toBe("audio")
    expect(mediaKind("paper.pdf")).toBe("pdf")
    // HTML is deliberately not on it: served inline it would run as the dashboard.
    expect(mediaKind("index.html")).toBeNull()
    expect(mediaKind("nginx.conf")).toBeNull()
    expect(mediaKind("Makefile")).toBeNull()
  })

  test("only the archives the backend can extract count as extractable", () => {
    expect(isArchive("site.tar.gz")).toBe(true)
    expect(isArchive("site.zip")).toBe(true)
    expect(isArchive("site.7z")).toBe(false)
  })

  test("a thumbnail is tried for any picture the server copies, a small other one, or any video", () => {
    const base = { isDir: false, size: 1024 }
    expect(thumbnailKind({ ...base, name: "a.png" })).toBe("image")
    expect(thumbnailKind({ ...base, name: "a.JPG", size: 40 << 20 })).toBe("image")
    expect(thumbnailKind({ ...base, name: "a.webp", size: 40 << 20 })).toBeNull()
    expect(thumbnailKind({ ...base, name: "a.mp4", size: 40 << 20 })).toBe("video")
    expect(thumbnailKind({ ...base, name: "a.png", isDir: true })).toBeNull()
    expect(thumbnailKind({ ...base, name: "empty.png", size: 0 })).toBeNull()
  })

  test("a picture is drawn from the server's copy, else from the file while it is small", () => {
    const photo = { name: "photo.jpg", path: "/p/photo.jpg", size: 12 << 20, modified: "" }
    expect(thumbnailSrc(photo)).toMatch(/\/files\/thumbnail\?path=%2Fp%2Fphoto\.jpg/)
    // The copy was refused and the file is too big to draw itself: nothing.
    expect(thumbnailSrc(photo, true)).toBeNull()
    expect(thumbnailSrc({ ...photo, size: 1024 }, true)).toMatch(/\/files\/raw\?/)
    expect(thumbnailSrc({ ...photo, name: "logo.svg", size: 1024 })).toMatch(/\/files\/raw\?/)
  })
})

describe("names", () => {
  test("keep-both numbers a taken name the way a desktop does", () => {
    const taken = new Set(["photo.jpg", "photo (2).jpg"])
    expect(numberedName("photo.jpg", taken)).toBe("photo (3).jpg")
    expect(numberedName("new.jpg", taken)).toBe("new.jpg")
    expect(numberedName("README", new Set(["README"]))).toBe("README (2)")
  })

  test("a duplicate made on purpose is a copy beside its original", () => {
    const taken = new Set(["nginx.conf", "nginx copy.conf"])
    expect(uniqueName("nginx.conf", taken)).toBe("nginx copy 2.conf")
    expect(uniqueName(".env", new Set([".env"]))).toBe(".env copy")
  })
})

describe("paths", () => {
  test("containment treats the root as holding everything", () => {
    expect(isWithin("/home/op/a", "/home/op")).toBe(true)
    expect(isWithin("/home/op", "/home/op")).toBe(true)
    expect(isWithin("/home/operator", "/home/op")).toBe(false)
    expect(isWithin("/etc", "/")).toBe(true)
  })

  test("a path is on the deepest mount that holds it", () => {
    const mounts = [{ mountpoint: "/" }, { mountpoint: "/srv" }, { mountpoint: "/srv/data" }]
    expect(mountOf(mounts, "/srv/data/pg/base")).toBe(mounts[2])
    expect(mountOf(mounts, "/srv/database")).toBe(mounts[1])
    expect(mountOf(mounts, "/home/op")).toBe(mounts[0])
    expect(mountOf([{ mountpoint: "/boot" }], "/home/op")).toBeUndefined()
    // No folder yet, or a frame that carried no mounts: no reading, not an error.
    expect(mountOf(mounts, null)).toBeUndefined()
    expect(mountOf(undefined, "/srv")).toBeUndefined()
    expect(mountOf({}, "/srv")).toBeUndefined()
  })

  test("a path under another mount point of a share is on the share", () => {
    const root = { mountpoint: "/" }
    const srv = { mountpoint: "/srv" }
    const box = {
      mountpoint: "/mnt/box",
      alsoAt: ["/srv/films", "/var/lib/docker/volumes/b/_data"],
    }
    const mounts = [root, srv, box]
    expect(mountOf(mounts, "/srv/films/2024")).toBe(box)
    expect(mountOf(mounts, "/var/lib/docker/volumes/b/_data")).toBe(box)
    expect(mountOf(mounts, "/srv/filmsy")).toBe(srv)
    expect(mountOf(mounts, "/mnt/box/a")).toBe(box)
    // A disk mounted deeper inside the bind is still the deeper one.
    const deeper = { mountpoint: "/srv/films/cache" }
    expect(mountOf([...mounts, deeper], "/srv/films/cache/x")).toBe(deeper)
  })

  test("join and parent agree", () => {
    expect(joinPath("/", "a")).toBe("/a")
    expect(joinPath("/x/", "a")).toBe("/x/a")
    expect(parentOf("/x/a")).toBe("/x")
    expect(parentOf("/a")).toBe("/")
    expect(parentOf("/")).toBe("/")
  })
})
