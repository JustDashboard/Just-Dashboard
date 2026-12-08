import { expect, test } from "bun:test"
import { inScope, scopedCrumbs, scopedName, scopedParent, trailFor, visitScoped } from "./scope"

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
