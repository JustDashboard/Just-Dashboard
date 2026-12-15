import { expect, test } from "bun:test"
import {
  containerMounts,
  firstOpen,
  joinReports,
  knownState,
  measureGroups,
  mountWhere,
  NOT_KEPT,
  notKeptPaths,
  shownPlace,
  sourceState,
  whyClosed,
} from "./storage"

const volume = {
  type: "volume",
  name: "app_data",
  source: "/var/lib/docker/volumes/app_data/_data",
  destination: "/data",
  mode: "z",
  rw: true,
}
const bind = { type: "bind", source: "/srv/app/files", destination: "/files", mode: "", rw: true }
const socket = {
  type: "bind",
  source: "/var/run/docker.sock",
  destination: "/var/run/docker.sock",
  mode: "",
  rw: true,
}
const tmpfs = { type: "tmpfs", source: "", destination: "/tmp", mode: "", rw: true }

test("a mount is named where it really is", () => {
  expect(mountWhere(volume)).toBe("app_data")
  expect(mountWhere({ ...volume, name: undefined })).toBe(volume.source)
  expect(mountWhere(bind)).toBe("/srv/app/files")
  expect(mountWhere(tmpfs)).toBe("Memory")
  expect(mountWhere(socket)).toBe("Docker's own socket")
})

test("memory and sockets are known closed without asking the server", () => {
  expect(knownState(tmpfs)).toBe("memory")
  expect(knownState(socket)).toBe("socket")
  expect(knownState(volume)).toBe(null)
  expect(knownState(bind)).toBe(null)
  expect(whyClosed("outside")).toMatch(/JD_FILE_ROOTS/)
  expect(whyClosed("folder")).toBe(undefined)
})

test("the tab opens on the first folder, else the first file", () => {
  expect(firstOpen([], [])).toBe(-1)
  expect(firstOpen([tmpfs, bind, volume], ["memory", "file", "folder"])).toBe(2)
  expect(firstOpen([tmpfs, bind], ["memory", "file"])).toBe(1)
  expect(firstOpen([tmpfs, socket], ["memory", "socket"])).toBe(-1)
})

test("what is not kept is said in as few paths as say it", () => {
  const changes = [
    { path: "/home", kind: "modified" },
    { path: "/home/node", kind: "modified" },
    { path: "/home/node/.cache", kind: "added" },
    { path: "/home/node/.cache/n8n", kind: "added" },
    { path: "/home/node/.cache/n8n/a.json", kind: "added" },
    { path: "/etc", kind: "modified" },
    { path: "/etc/app.conf", kind: "modified" },
    { path: "/etc/hosts", kind: "modified" },
    { path: "/tmp", kind: "modified" },
    { path: "/tmp/x", kind: "added" },
    { path: "/var/lib/app", kind: "added" },
    { path: "/var/lib/app/db", kind: "added" },
    { path: "/usr/bin/gone", kind: "deleted" },
  ]
  expect(notKeptPaths(changes)).toEqual([
    { path: "/etc/app.conf", kind: "modified" },
    { path: "/home/node/.cache", kind: "added" },
    { path: "/var/lib/app", kind: "added" },
  ])
  expect(notKeptPaths([])).toEqual([])
  expect(notKeptPaths(changes, [], 1)).toHaveLength(1)
})

test("a source is a folder by what it leads to, not by being a link", () => {
  expect(sourceState({ isDir: true })).toBe("folder")
  expect(sourceState({ isDir: false })).toBe("file")
  // /etc/localtime: a link to a zone file.
  expect(sourceState({ isDir: false, isSymlink: true })).toBe("file")
  expect(sourceState({ isDir: true, isSymlink: true })).toBe("folder")
  expect(sourceState({ isDir: false, isSymlink: true, linkBroken: true })).toBe("missing")
})

test("a device, a pipe or a socket bound in is not a file to open", () => {
  // As Go writes a stat's mode: the kind's letters, then the permissions.
  expect(sourceState({ isDir: false, mode: "-rw-r--r--" })).toBe("file")
  expect(sourceState({ isDir: false, mode: "urwxr-xr-x" })).toBe("file")
  // /dev/urandom bound in as the container's /dev/random, /dev/fuse, a disk.
  expect(sourceState({ isDir: false, mode: "Dcrw-rw-rw-" })).toBe("device")
  expect(sourceState({ isDir: false, mode: "Drw-rw----" })).toBe("device")
  expect(sourceState({ isDir: false, mode: "prw-r--r--" })).toBe("device")
  // A socket not named `.sock`: dbus's system_bus_socket.
  expect(sourceState({ isDir: false, mode: "Srwxrwxrwx" })).toBe("device")
  // A link goes by what it ends at; with that unread, it is tried as a file.
  const link = { isDir: false, isSymlink: true, mode: "Lrwxrwxrwx" }
  expect(sourceState(link, { mode: "Dcrw-rw-rw-" })).toBe("device")
  expect(sourceState(link, { mode: "-rw-r--r--" })).toBe("file")
  expect(sourceState(link)).toBe("file")
  expect(whyClosed("device")).toMatch(/^A device, a pipe or a socket/)
})

test("a folder changed only by noise or deletions under it is not a path of its own", () => {
  const changes = [
    { path: "/var", kind: "modified" },
    { path: "/var/log", kind: "modified" },
    { path: "/var/log/nginx/access.log", kind: "added" },
    { path: "/usr", kind: "modified" },
    { path: "/usr/share/doc", kind: "deleted" },
    { path: "/srv/app.db", kind: "added" },
  ]
  expect(notKeptPaths(changes)).toEqual([{ path: "/srv/app.db", kind: "added" }])
})

test("a mount point is kept by its mount, and a folder made to hold one holds nothing", () => {
  // As a real daemon's `docker diff` lists a volume at /vol, a bind at /hostmnt,
  // a --tmpfs at /scratchx, a --mount type=tmpfs at /scratchm and an anonymous
  // volume at /data/anon, beside what the container wrote in /srv/out.
  const changes = [
    { path: "/vol", kind: "added" },
    { path: "/srv", kind: "modified" },
    { path: "/srv/out", kind: "added" },
    { path: "/srv/out/a", kind: "added" },
    { path: "/scratchx", kind: "added" },
    { path: "/data", kind: "added" },
    { path: "/data/anon", kind: "added" },
    { path: "/hostmnt", kind: "added" },
    { path: "/scratchm", kind: "added" },
  ]
  const mounted = ["/vol", "/hostmnt", "/scratchm", "/data/anon", "/scratchx"]
  expect(notKeptPaths(changes, mounted)).toEqual([{ path: "/srv/out", kind: "added" }])
  // Without the mounts, each mount point reads as written.
  expect(notKeptPaths(changes).map((c) => c.path)).toEqual([
    "/data",
    "/hostmnt",
    "/scratchm",
    "/scratchx",
    "/srv/out",
    "/vol",
  ])
  // What is written under a mount is the mount's, however deep, and a
  // destination written with a slash at its end is the same place.
  expect(
    notKeptPaths(
      [
        { path: "/home/node/.n8n", kind: "modified" },
        { path: "/home/node/.n8n/database.sqlite", kind: "added" },
        { path: "/home/node/.n8nother", kind: "added" },
      ],
      ["/home/node/.n8n/"],
    ),
  ).toEqual([{ path: "/home/node/.n8nother", kind: "added" }])
})

test("a folder that holds a mount and something written is still listed", () => {
  const changes = [
    { path: "/data", kind: "added" },
    { path: "/data/anon", kind: "added" },
    { path: "/data/export.csv", kind: "added" },
    // Folders made only to reach a mount, however many deep.
    { path: "/opt", kind: "added" },
    { path: "/opt/app", kind: "added" },
    { path: "/opt/app/media", kind: "added" },
  ]
  expect(notKeptPaths(changes, ["/data/anon", "/opt/app/media"])).toEqual([
    { path: "/data", kind: "added" },
  ])
  // A folder above a mount, written into deeper down, stands for what was written.
  expect(
    notKeptPaths(
      [
        { path: "/opt", kind: "added" },
        { path: "/opt/app", kind: "added" },
        { path: "/opt/app/media", kind: "added" },
        { path: "/opt/app/cache", kind: "added" },
      ],
      ["/opt/app/media"],
    ),
  ).toEqual([{ path: "/opt", kind: "added" }])
})

test("a memory mount given as --tmpfs is a mount of the container's", () => {
  const detail = { mounts: [volume], tmpfs: ["/scratch", "/data"] }
  // /data is a volume already: Docker refuses two mounts there, but nothing is listed twice.
  expect(containerMounts(detail)).toEqual([
    volume,
    { type: "tmpfs", source: "", destination: "/scratch", mode: "", rw: true },
  ])
  expect(containerMounts({ mounts: [volume] })).toEqual([volume])
  expect(knownState(containerMounts(detail)[1])).toBe("memory")
  expect(mountWhere(containerMounts(detail)[1])).toBe("Memory")
})

test("the tab holds still until it has what it chooses between", () => {
  const mounts = [socket, volume, bind]
  const read = ["socket", "folder", "folder"]
  const shown = (input) =>
    shownPlace({ chosen: null, mounts, states: read, notKept: 2, changesRead: true, ...input })
  // Not kept is read before the mounts are: nothing yet, not Not kept for a moment.
  expect(shown({ states: undefined })).toEqual({ current: null, settled: false })
  // A folder mount needs no word from the diff.
  expect(shown({ changesRead: false })).toEqual({ current: "volume:/data", settled: true })
  // Without one, Not kept waits for the diff, then opens if anything is in it.
  const closed = ["socket", "missing", "file"]
  expect(shown({ states: closed, changesRead: false })).toEqual({ current: null, settled: false })
  expect(shown({ states: closed })).toEqual({ current: NOT_KEPT, settled: true })
  expect(shown({ states: closed, notKept: 0 })).toEqual({ current: null, settled: true })
})

test("a place picked stays open while the container has it", () => {
  const mounts = [volume, bind]
  const base = { mounts, states: ["folder", "folder"], notKept: 1, changesRead: true }
  expect(shownPlace({ ...base, chosen: "bind:/files" }).current).toBe("bind:/files")
  expect(shownPlace({ ...base, chosen: NOT_KEPT }).current).toBe(NOT_KEPT)
  // Picked before the reads are in, it is shown at once.
  expect(shownPlace({ ...base, chosen: "bind:/files", states: undefined }).current).toBe(
    "bind:/files",
  )
  // Gone from the container, or nothing left not kept: the tab opens as it would.
  expect(shownPlace({ ...base, chosen: "bind:/old" }).current).toBe("volume:/data")
  expect(shownPlace({ ...base, chosen: NOT_KEPT, notKept: 0 }).current).toBe("volume:/data")
})

test("Measure sends a long list in groups that fit an address", () => {
  expect(measureGroups([])).toEqual([])
  expect(measureGroups(["/a", "/b"])).toEqual([["/a", "/b"]])
  const long = Array.from(
    { length: 200 },
    (_, i) => `/home/node/.cache/n8n/workflow-${i}/data.json`,
  )
  const groups = measureGroups(long)
  expect(groups.length).toBeGreaterThan(1)
  expect(groups.flat()).toEqual(long)
  for (const group of groups) {
    expect(new URLSearchParams(group.map((path) => ["path", path])).toString().length).toBeLessThan(
      4000,
    )
  }
  // A path longer than the budget still goes, alone.
  const huge = `/${"x".repeat(5000)}`
  expect(measureGroups(["/a", huge, "/b"])).toEqual([["/a"], [huge], ["/b"]])
})

test("the groups' measurements read as one", () => {
  const report = (state, entries, accounted) => ({
    containerId: "c",
    name: "n8n",
    measuredAt: "2026-12-09T00:00:00Z",
    total: 900,
    accounted,
    state,
    reason: state === "measured" ? undefined : "no du",
    entries,
    unbacked: [],
  })
  const a = { path: "/a", size: 100, persistent: false, kind: "other" }
  const b = { path: "/b", size: 50, persistent: false, kind: "other" }
  expect(joinReports([])).toBe(null)
  const joined = joinReports([report("measured", [a], 100), report("measured", [b], 50)])
  expect(joined.entries).toEqual([a, b])
  expect(joined.accounted).toBe(150)
  expect(joined.total).toBe(900)
  // One group that failed leaves the others' figures; none measured says why.
  expect(joinReports([report("failed", [], 0), report("measured", [b], 50)]).entries).toEqual([b])
  expect(joinReports([report("failed", [], 0)]).reason).toBe("no du")
})
