import { describe, expect, test } from "bun:test"
import goCases from "./exclusions.go-cases.json"
import {
  cleanPath,
  excluded,
  excludedUnder,
  exclusionProblem,
  match,
  normalisePattern,
  within,
} from "./exclusions"

describe("match", () => {
  // Every pair answered by Go's own filepath.Match (go1.26), null where Go
  // says the pattern is malformed: the form and the run must agree.
  test("answers as Go's filepath.Match does", () => {
    const wrong = goCases.filter(({ p, n, want }) => match(p, n) !== want)
    expect(wrong).toEqual([])
    expect(goCases.length).toBeGreaterThan(500)
  })

  test("is linear on a pattern built to make a backtracking matcher stall", () => {
    const pattern = `${"*a".repeat(40)}*b`
    const name = "a".repeat(4096)
    const started = performance.now()
    expect(match(pattern, name)).toBe(false)
    expect(excluded(`/srv/${name}`, [pattern])).toBe(false)
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe("excluded", () => {
  test("reads a pattern as the run does: base name, whole path, a folder and under it", () => {
    expect(excluded("/srv/app/node_modules", ["node_modules/"])).toBe(true)
    expect(excluded("/srv/app/node_modules/x/y", ["/srv/app/node_modules/"])).toBe(true)
    expect(excluded("/srv/app/cache", ["/srv/app/cache"])).toBe(true)
    expect(excluded("/srv/app/cached", ["/srv/app/cache"])).toBe(false)
    expect(excluded("/srv/app/a.log", ["*.log"])).toBe(true)
    expect(excluded("/srv/app", [""])).toBe(false)
  })

  test("trims a line as a save does", () => {
    expect(normalisePattern("  cache//  ")).toBe("cache")
    expect(normalisePattern("/")).toBe("/")
  })
})

describe("excludedUnder", () => {
  test("a destination inside a source is passed over by a bare name of a folder on its way", () => {
    expect(excludedUnder("/srv", "/srv/data/backups", ["backups"])).toBe(true)
    expect(excludedUnder("/srv", "/srv/data/backups", ["data"])).toBe(true)
    expect(excludedUnder("/srv", "/srv/data/backups", ["/srv/data"])).toBe(true)
    expect(excludedUnder("/srv", "/srv/data/backups", ["*.log"])).toBe(false)
    // Only between the destination and the source: what is above the source
    // is not walked.
    expect(excludedUnder("/srv/app", "/srv/app/backups", ["srv"])).toBe(false)
  })

  test("paths are read cleaned", () => {
    expect(cleanPath("/srv//app/../data/./x/")).toBe("/srv/data/x")
    expect(within("/srv/", "/srv/app")).toBe(true)
    expect(within("/srv", "/srvx")).toBe(false)
    expect(within("/", "/srv")).toBe(true)
  })
})

describe("exclusionProblem", () => {
  test("says what a save refuses", () => {
    expect(exclusionProblem(["[abc"], ["/srv"])).toBe("[abc is not a pattern that can be matched.")
    expect(exclusionProblem(["cache/*"], ["/srv"])).toMatch(/^Leave out a full path/)
    expect(exclusionProblem(["*"], ["/srv/app"])).toBe(
      "* leaves out the whole of /srv/app, so the backup would take nothing from it.",
    )
    expect(exclusionProblem(["/srv/app/"], ["/srv/app"])).toMatch(/leaves out the whole of/)
    expect(exclusionProblem(["*.log", "node_modules", "/srv/app/cache"], ["/srv/app"])).toBe(null)
  })
})
