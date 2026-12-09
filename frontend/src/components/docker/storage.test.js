import { expect, test } from "bun:test"
import {
  firstOpen,
  knownState,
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
  expect(notKeptPaths(changes, 1)).toHaveLength(1)
})

test("a source is a folder by what it leads to, not by being a link", () => {
  expect(sourceState({ isDir: true })).toBe("folder")
  expect(sourceState({ isDir: false })).toBe("file")
  // /etc/localtime: a link to a zone file.
  expect(sourceState({ isDir: false, isSymlink: true })).toBe("file")
  expect(sourceState({ isDir: true, isSymlink: true })).toBe("folder")
  expect(sourceState({ isDir: false, isSymlink: true, linkBroken: true })).toBe("missing")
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
