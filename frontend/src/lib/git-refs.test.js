import { describe, expect, test } from "bun:test"
import { matchesRefName, refNameMatcher } from "./git-refs"

describe("searching the Branches tab by name", () => {
  test("an empty or blank box matches every name", () => {
    expect(matchesRefName("main", "")).toBe(true)
    expect(matchesRefName("main", "   ")).toBe(true)
  })

  test("a part of the name matches, whatever its case", () => {
    expect(matchesRefName("feat/0.9.3-Stack-Page", "stack")).toBe(true)
    expect(matchesRefName("feat/0.9.3-stack-page", "STACK")).toBe(true)
    expect(matchesRefName("feat/0.9.3-stack-page", "volume")).toBe(false)
  })

  test("every word has to appear, in any order", () => {
    expect(matchesRefName("origin/release", "origin release")).toBe(true)
    expect(matchesRefName("origin/release", "release origin")).toBe(true)
    expect(matchesRefName("origin/release", "origin main")).toBe(false)
  })

  test("a slash or a dot is matched as typed", () => {
    expect(matchesRefName("patch/0.9.3", "patch/0.9")).toBe(true)
    expect(matchesRefName("patch/0.9.3", "0.9.4")).toBe(false)
  })

  test("what a pattern would read as a wildcard is a letter like any other", () => {
    expect(matchesRefName("fix/[draft]-a+b", "[draft]")).toBe(true)
    expect(matchesRefName("fix/[draft]-a+b", "a+b")).toBe(true)
    expect(matchesRefName("feature", "f.*e")).toBe(false)
    expect(matchesRefName("feature", "(")).toBe(false)
    expect(matchesRefName("a\\b", "\\")).toBe(true)
  })

  test("tabs and runs of spaces part words as one space does", () => {
    expect(matchesRefName("origin/release", "  origin\t\trelease  ")).toBe(true)
  })

  test("a query far longer than any name is answered over thousands of names", () => {
    const names = Array.from({ length: 5000 }, (_, i) => `feat/branch-${i}`)
    const long = refNameMatcher(`feat ${"x".repeat(100_000)}`)
    const started = performance.now()
    expect(names.some(long)).toBe(false)
    // 49, 490 to 499 and 4900 to 4999.
    expect(names.filter(refNameMatcher("BRANCH-49 feat")).length).toBe(111)
    // The words are read once for the whole list: per name, the paste was
    // lowered and split five thousand times.
    expect(performance.now() - started).toBeLessThan(250)
  })

  test("one name and the whole list answer alike", () => {
    const matches = refNameMatcher("0.9.3 stack")
    for (const name of ["feat/0.9.3-stack-page", "feat/0.9.3-volume", "stack-0.9.3", "main"])
      expect(matches(name)).toBe(matchesRefName(name, "0.9.3 stack"))
  })
})
