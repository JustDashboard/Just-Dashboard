import { expect, test } from "bun:test"
import {
  inScope,
  isPlaceTop,
  leaveScoped,
  leavesScope,
  linkLeadsTo,
  refusalOf,
  scopedCrumbs,
  scopedName,
  scopedParent,
  settleScoped,
  trailFor,
  visitScoped,
} from "./scope"

const VOLUME = "/var/lib/docker/volumes/app_data/_data"
const root = { path: VOLUME, label: "/data" }

test("a place holds its own folders and nothing beside or above it", () => {
  expect(inScope(VOLUME, VOLUME)).toBe(true)
  expect(inScope(`${VOLUME}/uploads/2026`, VOLUME)).toBe(true)
  expect(inScope(`${VOLUME}/`, VOLUME)).toBe(true)
  expect(inScope("/var/lib/docker/volumes/app_data", VOLUME)).toBe(false)
  expect(inScope(`${VOLUME}-other`, VOLUME)).toBe(false)
  expect(inScope("/etc", VOLUME)).toBe(false)
})

test("Up stops at the place's top", () => {
  expect(scopedParent(VOLUME, VOLUME)).toBe(null)
  expect(scopedParent(`${VOLUME}/uploads`, VOLUME)).toBe(VOLUME)
  expect(scopedParent(`${VOLUME}/uploads/2026`, VOLUME)).toBe(`${VOLUME}/uploads`)
  expect(scopedParent("/etc/nginx", VOLUME)).toBe(null)
})

test("the crumbs start at the place, named as the container sees it", () => {
  expect(scopedCrumbs(VOLUME, root)).toEqual([{ label: "/data", href: VOLUME }])
  expect(scopedCrumbs(`${VOLUME}/uploads/2026`, root)).toEqual([
    { label: "/data", href: VOLUME },
    { label: "uploads", href: `${VOLUME}/uploads` },
    { label: "2026", href: `${VOLUME}/uploads/2026` },
  ])
  // Somewhere the place does not hold has nothing below the place.
  expect(scopedCrumbs("/etc", root)).toEqual([{ label: "/data", href: VOLUME }])
  expect(scopedCrumbs("/srv/site/public", { path: "/", label: "/" })).toEqual([
    { label: "/", href: "/" },
    { label: "srv", href: "/srv" },
    { label: "site", href: "/srv/site" },
    { label: "public", href: "/srv/site/public" },
  ])
})

test("a folder is named by the place's name and the rest of its path", () => {
  expect(scopedName(VOLUME, root)).toBe("/data")
  expect(scopedName(`${VOLUME}/uploads`, root)).toBe("/data/uploads")
  expect(scopedName("/srv/files/a", { path: "/srv/files", label: "/" })).toBe("/a")
  expect(scopedName("/etc", root)).toBe("/etc")
})

test("Back and Forward are the embed's own, and stay inside the place", () => {
  let trail = trailFor({ root: null, paths: [], index: 0 }, VOLUME)
  expect(trail).toEqual({ root: VOLUME, paths: [VOLUME], index: 0 })
  trail = visitScoped(trail, `${VOLUME}/uploads/`)
  trail = visitScoped(trail, `${VOLUME}/uploads/2026`)
  expect(trail.paths).toEqual([VOLUME, `${VOLUME}/uploads`, `${VOLUME}/uploads/2026`])
  expect(trail.index).toBe(2)
  // Somewhere outside is refused rather than visited.
  expect(visitScoped(trail, "/etc")).toBe(trail)
  // The same folder again is no visit.
  expect(visitScoped(trail, `${VOLUME}/uploads/2026`)).toBe(trail)
  // A visit after Back drops what was ahead.
  const back = { ...trail, index: 0 }
  expect(visitScoped(back, `${VOLUME}/logs`).paths).toEqual([VOLUME, `${VOLUME}/logs`])
  // Another place starts a trail of its own; the same place keeps this one.
  expect(trailFor(trail, VOLUME)).toBe(trail)
  expect(trailFor(trail, "/srv/files")).toEqual({
    root: "/srv/files",
    paths: ["/srv/files"],
    index: 0,
  })
  expect(trailFor(trail, null)).toEqual({ root: null, paths: [], index: 0 })
})

// A bind whose source is a link: the server lists it where the link leads.
const LINK = "/srv/app/files"
const REAL = "/mnt/disk2/app-files"
const linked = { path: LINK, label: "/files", real: REAL }

test("a place whose source is a link is the place under both names", () => {
  expect(inScope(LINK, linked)).toBe(true)
  expect(inScope(`${REAL}/exports`, linked)).toBe(true)
  expect(inScope("/mnt/disk2", linked)).toBe(false)
  expect(scopedParent(REAL, linked)).toBe(null)
  expect(scopedParent(LINK, linked)).toBe(null)
  expect(scopedParent(`${REAL}/exports`, linked)).toBe(REAL)
  expect(scopedCrumbs(`${REAL}/exports/2026`, linked)).toEqual([
    { label: "/files", href: LINK },
    { label: "exports", href: `${REAL}/exports` },
    { label: "2026", href: `${REAL}/exports/2026` },
  ])
  expect(scopedName(`${REAL}/exports`, linked)).toBe("/files/exports")
  // Its top is the place under either name: Up from a folder in it lands on
  // the folder the link leads to, which the details pane calls the place.
  expect(isPlaceTop(LINK, linked)).toBe(true)
  expect(isPlaceTop(`${REAL}/`, linked)).toBe(true)
  expect(isPlaceTop(`${REAL}/exports`, linked)).toBe(false)
  expect(isPlaceTop("/mnt/disk2", linked)).toBe(false)
  expect(isPlaceTop(VOLUME, root)).toBe(true)
  expect(isPlaceTop(`${VOLUME}/uploads`, root)).toBe(false)
})

test("the place's top is learnt as the server lists it, once", () => {
  const trail = trailFor({ root: null, paths: [], index: 0 }, LINK)
  // Listed under its own path, nothing is learnt.
  expect(settleScoped(trail, LINK)).toBe(trail)
  const settled = settleScoped(trail, `${REAL}/`)
  expect(settled.real).toBe(REAL)
  expect(settleScoped(settled, "/elsewhere")).toBe(settled)
  // Its folders are then the place's, and visited.
  const visited = visitScoped(settled, `${REAL}/exports`)
  expect(visited.paths).toEqual([LINK, `${REAL}/exports`])
  expect(visited.real).toBe(REAL)
  // Before it is learnt, they are not.
  expect(visitScoped(trail, `${REAL}/exports`)).toBe(trail)
  // Another place forgets it.
  expect(trailFor(visited, "/srv/other").real).toBe(undefined)
})

test("a link is read where the server would follow it", () => {
  const entry = (name, linkTarget) => ({
    path: `${VOLUME}/${name}`,
    isSymlink: true,
    linkTarget,
  })
  expect(linkLeadsTo({ path: `${VOLUME}/a`, isSymlink: false })).toBe(null)
  expect(linkLeadsTo(entry("current", "releases/3"))).toBe(`${VOLUME}/releases/3`)
  expect(linkLeadsTo(entry("current", "./releases/../releases/3/"))).toBe(`${VOLUME}/releases/3`)
  expect(linkLeadsTo(entry("up", "../../x"))).toBe("/var/lib/docker/volumes/x")
  // An absolute target is this server's path, not the container's.
  expect(leavesScope(entry("data", "/data/releases/3"), root)).toBe(true)
  expect(leavesScope(entry("token", "../../../secrets/token"), root)).toBe(true)
  expect(leavesScope(entry("current", "releases/3"), root)).toBe(false)
  expect(leavesScope(entry("self", `${VOLUME}/logs`), root)).toBe(false)
  expect(leavesScope({ path: `${VOLUME}/plain`, isSymlink: false }, root)).toBe(false)
})

test("a link to a link is judged by where the server says it ends", () => {
  // `hop → out`, and `out` leads out: the target alone reads as inside.
  const hop = { path: `${VOLUME}/hop`, isSymlink: true, linkTarget: "out" }
  expect(leavesScope(hop, root)).toBe(false)
  expect(leavesScope({ ...hop, linkEnd: "/etc/shadow" }, root)).toBe(true)
  // A `..` that climbs out of a folder that is itself a link.
  const climb = { path: `${VOLUME}/cache`, isSymlink: true, linkTarget: "nodes/../store" }
  expect(linkLeadsTo(climb)).toBe(`${VOLUME}/store`)
  expect(leavesScope({ ...climb, linkEnd: "/var/cache/store" }, root)).toBe(true)
  // And one that ends inside, however it gets there, stays in.
  expect(leavesScope({ ...hop, linkEnd: `${VOLUME}/releases/3/` }, root)).toBe(false)
  expect(linkLeadsTo({ ...hop, linkEnd: `${VOLUME}/releases/3/` })).toBe(`${VOLUME}/releases/3`)
  // In a linked mount, an end in either of its names is the place.
  expect(leavesScope({ ...hop, path: `${REAL}/hop`, linkEnd: `${REAL}/a` }, linked)).toBe(false)
})

test("a folder listed outside is taken off the trail, and the trail goes back", () => {
  let trail = trailFor({ root: null, paths: [], index: 0 }, VOLUME)
  trail = visitScoped(trail, `${VOLUME}/a`)
  trail = visitScoped(trail, `${VOLUME}/a/out`)
  trail = visitScoped(trail, `${VOLUME}/b`)
  const outside = { ...trail, index: 2 }
  const left = leaveScoped(outside, `${VOLUME}/a/out/`)
  expect(left.paths).toEqual([VOLUME, `${VOLUME}/a`, `${VOLUME}/b`])
  expect(left.index).toBe(1)
  // Only the folder it is on: a stale call changes nothing.
  expect(leaveScoped(left, `${VOLUME}/a/out`)).toBe(left)
  // At the top there is nowhere further back: the top stays.
  const top = trailFor({ root: null, paths: [], index: 0 }, VOLUME)
  expect(leaveScoped(top, VOLUME)).toEqual({ root: VOLUME, paths: [VOLUME], index: 0 })
})

test("a refusal says where the link leads, or why the container reads it elsewhere", () => {
  expect(refusalOf("backups", root, "/srv/backups", "/srv/backups")).toEqual({
    title: "backups leads out of /data",
    description: "On this server it leads to /srv/backups. Open in Files follows it there.",
  })
  // The container reads /data/releases/3 inside its mount; this server does not.
  expect(refusalOf("current", root, "/data/releases/3", "/data/releases/3").description).toBe(
    "The container reads /data/releases/3 inside /data; this server reads its own.",
  )
  expect(refusalOf("x", root, null).description).toBe("Open in Files follows it there.")
})
