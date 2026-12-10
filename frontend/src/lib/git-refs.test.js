import { describe, expect, test } from "bun:test"
import { matchesRefName } from "./git-refs"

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
})
