import { describe, expect, test } from "bun:test"
import goCases from "./exclusions.go-cases.json"
import goPaths from "./exclusions.go-paths.json"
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

  test("does not read on past a chunk that failed, as Go does not", () => {
    // Go answers false, not a bad pattern: a save keeps such a line, so the
    // page must not hold the step on it.
    expect(match("a*\\", "")).toBe(false)
    expect(match("a*[", "b")).toBe(false)
    expect(exclusionProblem(["a*["], ["/srv"])).toBe(null)
  })

  test("compares a class by code point, as Go compares runes", () => {
    expect(match("[\uE000-\u{10FFFF}]", "\u{1F600}")).toBe(true)
    expect(match("[\u{1F600}-\u{1F64F}]", "\uFFFD")).toBe(false)
  })

  test("is linear on a pattern built to make a backtracking matcher stall", () => {
    const pattern = `${"*a".repeat(40)}*b`
    const name = "a".repeat(4096)
    const started = performance.now()
    expect(match(pattern, name)).toBe(false)
    expect(excluded(`/srv/${name}`, [pattern])).toBe(false)
    expect(performance.now() - started).toBeLessThan(500)
  })

  test("stays linear on characters of several bytes, which it reads a byte at a time", () => {
    const started = performance.now()
    expect(match(`${"*é".repeat(40)}*😀`, "é".repeat(4096))).toBe(false)
    expect(match(`${"*[é-😀]".repeat(40)}*b`, "😀".repeat(4096))).toBe(false)
    expect(excluded(`/srv/${"日本".repeat(2048)}`, [`${"*?".repeat(40)}*b`])).toBe(false)
    expect(performance.now() - started).toBeLessThan(500)
  })

  test("trims a line in time linear in it, whatever runs of spaces or slashes it holds", () => {
    const started = performance.now()
    expect(normalisePattern(`a${" ".repeat(100_000)}b`)).toBe(`a${" ".repeat(100_000)}b`)
    expect(normalisePattern(`a${"/".repeat(100_000)}b/`)).toBe(`a${"/".repeat(100_000)}b`)
    expect(normalisePattern(`\u0085\u3000${"/".repeat(100_000)}\ufeff`)).toBe(
      `${"/".repeat(100_000)}\ufeff`,
    )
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

describe("paths, as Go reads them", () => {
  // Rows of the line as typed, source, path, path cleaned, within, excluded,
  // under, and whether a save refuses the line: every answer is Go's for the
  // line as a save keeps it, drawn from a seed (backend TestBackupsFormExclusionPathCasesAreGoAnswers says how to
  // draw them again, or many more).
  test("clean, within, excluded, excludedUnder and a save's refusal answer as Go does", () => {
    const wrong = goPaths.filter(
      ([pattern, source, path, clean, inside, left, under, bad]) =>
        cleanPath(path) !== clean ||
        within(source, path) !== inside ||
        excluded(clean, [pattern]) !== left ||
        (inside && excludedUnder(source, path, [pattern])) !== under ||
        /is not a pattern that can be matched\.$/.test(exclusionProblem([pattern], []) ?? "") !==
          bad,
    )
    expect(wrong).toEqual([])
    expect(goPaths.length).toBeGreaterThan(300)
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
