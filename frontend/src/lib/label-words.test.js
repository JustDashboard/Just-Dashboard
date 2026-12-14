import { describe, expect, test } from "bun:test"
import { createElement, Fragment } from "react"
import { nameSays, shownRuns, shownWords } from "./label-words"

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

describe("shownRuns", () => {
  test("parts runs where an element starts or ends, never inside text", () => {
    const span = (text) => createElement("span", null, text)
    expect(shownRuns(["443", span("tcp"), " caddy"])).toEqual(["443", "tcp", " caddy"])
    expect(shownRuns(["45", "%"])).toEqual(["45%"])
    expect(shownRuns(createElement(Fragment, null, "a", "b"))).toEqual(["ab"])
  })

  test("reads a component only through what its caller says it shows", () => {
    expect(shownRuns(createElement(Drawn))).toBeUndefined()
    expect(shownRuns(createElement(Drawn), () => "said")).toEqual(["said"])
    expect(shownRuns(["a", createElement(Drawn)], () => null)).toEqual(["a"])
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
    expect(nameSays("Open web on Processes", "web")).toBe(true)
  })

  test("is not led astray by a name that repeats a word", () => {
    expect(nameSays("Open web, web 2", "web 2")).toBe(true)
    expect(nameSays("Open web web", "web")).toBe(true)
    expect(nameSays("web 1 then web 2", "web 3")).toBe(false)
    const span = (text) => createElement("span", null, text)
    // Each run once, in order: a word said once is not two runs' word.
    expect(nameSays("caddy 3301", [span("caddy"), span("caddy")])).toBe(false)
    expect(nameSays("caddy, PID 3301", [span("caddy"), span("3301")])).toBe(true)
    expect(nameSays("3301, caddy", [span("caddy"), span("3301")])).toBe(false)
  })

  test("compares the words an element sets apart apart, and text run together together", () => {
    const span = (text) => createElement("span", null, text)
    expect(nameSays("443/tcp, caddy", [span("443"), " ", span("tcp"), " caddy"])).toBe(true)
    // "{share}%" in JSX is two strings, one run.
    expect(nameSays("45 MB of %", ["45", "%"])).toBe(false)
    // Punctuation between runs is set aside; symbols alone are not.
    expect(nameSays("caddy 3301", [span("caddy"), ", ", span("3301")])).toBe(true)
    expect(nameSays("caddy", [span("—"), " ", span("✓")])).toBe(false)
  })

  test("reads a long pattern under a name that repeats it", () => {
    const pattern = "GET /api/<id> ".repeat(150)
    expect(nameSays(`${pattern}: show its lines in History`, pattern)).toBe(true)
    expect(nameSays("a ".repeat(1000), `${"a ".repeat(999)}b`)).toBe(false)
  })

  test("keeps symbols alone readable, and hides only what shows nothing", () => {
    expect(nameSays("Open caddy", "—")).toBe(false)
    expect(nameSays("Open caddy", "✓")).toBe(false)
    expect(nameSays("Open caddy", "")).toBe(true)
    expect(nameSays("Open caddy", null)).toBe(true)
  })
})
