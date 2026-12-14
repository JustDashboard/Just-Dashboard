import { describe, expect, test } from "bun:test"
import { createElement, Fragment } from "react"
import { nameSays, shownWords } from "./label-words"

function Drawn() {
  return "words the caller cannot see"
}

describe("shownWords", () => {
  test("reads text, numbers, host elements and fragments", () => {
    expect(shownWords("curl")).toBe("curl")
    expect(shownWords(404)).toBe("404")
    expect(
      shownWords(createElement(Fragment, null, "CPU", createElement("span", null, " 4"))),
    ).toBe("CPU 4")
    expect(shownWords([false, null, "a", undefined])).toBe("a")
  })

  test("does not know what a component draws", () => {
    expect(shownWords(createElement(Drawn))).toBeUndefined()
    expect(shownWords(["CPU", createElement(Drawn)])).toBeUndefined()
  })
})

describe("nameSays", () => {
  test("holds the words as whole words, case and punctuation aside", () => {
    expect(nameSays("Traffic on Logs", "Traffic")).toBe(true)
    expect(nameSays("Open caddy, process 3301", "caddy")).toBe(true)
    expect(nameSays("Browse the keys under user:", "user:*")).toBe(true)
    expect(nameSays("ens3, up", "ens3")).toBe(true)
  })

  test("is false where the name leaves a word out or the words are unknown", () => {
    expect(nameSays("Requests on Logs", "Traffic")).toBe(false)
    expect(nameSays("Open Processes", "postgres")).toBe(false)
    expect(nameSays("Open caddyserver", "caddy")).toBe(false)
    expect(nameSays(undefined, "caddy")).toBe(false)
    expect(nameSays("Show every 404", createElement(Drawn))).toBe(false)
  })

  test("keeps the signs and separators that change what a figure says", () => {
    expect(nameSays("45 MB on Metrics", "45%")).toBe(false)
    expect(nameSays("CPU at 45%", "45%")).toBe(true)
    expect(nameSays("Show 3 lines", "×3")).toBe(false)
    expect(nameSays("Port 3 of web", "×3")).toBe(false)
    expect(nameSays("Down 12 since noon", "-12")).toBe(false)
    expect(nameSays("Open the 1 5 build", "1.5")).toBe(false)
    expect(nameSays("Allow 198.51.100.4", "198.51.100.4")).toBe(true)
    expect(nameSays("Allow 198.51.100.40", "198.51.100.4")).toBe(false)
    expect(nameSays("At 10 30", "10:30")).toBe(false)
    expect(nameSays("Show every request to /api/users", "/api/users")).toBe(true)
    expect(nameSays("Show every request to api users", "/api/users")).toBe(false)
    expect(nameSays("Only lines of 2s or more", "≥ 2s")).toBe(false)
  })

  test("reads hyphens, case and letters beyond ASCII as words", () => {
    expect(nameSays("Re-run the build", "re-run")).toBe(true)
    expect(nameSays("Open CAFÉ", "café")).toBe(true)
    // A decomposed accent is the same word as a composed one.
    expect(nameSays("Open cafe\u0301", "café")).toBe(true)
    expect(nameSays("Open cafe", "café")).toBe(false)
    expect(nameSays("Open 日本語のログ", "日本語")).toBe(false)
    expect(nameSays("Open 日本語", "日本語")).toBe(true)
    expect(nameSays("Open µs readings", "μs")).toBe(true)
  })

  test("asks for the words in the order shown", () => {
    expect(nameSays("Open web on api", "api web")).toBe(false)
    expect(nameSays("Open api web", "api web")).toBe(true)
  })

  test("keeps symbols alone readable, and hides only what shows nothing", () => {
    expect(nameSays("Open caddy", "—")).toBe(false)
    expect(nameSays("Open caddy", "✓")).toBe(false)
    expect(nameSays("Open caddy", "")).toBe(true)
    expect(nameSays("Open caddy", null)).toBe(true)
  })
})
