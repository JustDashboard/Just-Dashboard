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
})
