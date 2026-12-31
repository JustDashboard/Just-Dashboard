import { describe, expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Field } from "../form"
import { CODE_LENGTH, OneTimeCodeInput, RecoveryCodes, codeDigits } from "./one-time-code"

const input = (html) => html.match(/<input[^>]*>/)?.[0] ?? ""
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]

describe("OneTimeCodeInput", () => {
  test("is always numeric and a one-time code, at both sizes", () => {
    for (const size of ["flow", "reading", undefined]) {
      const tag = input(
        renderToStaticMarkup(h(OneTimeCodeInput, { id: "code", value: "", onChange() {}, size })),
      )
      expect(attr(tag, "inputMode")).toBe("numeric")
      expect(attr(tag, "autoComplete")).toBe("one-time-code")
      expect(attr(tag, "id")).toBe("code")
      // The six is applied to the digits, not by the browser to what was
      // pasted: a maxLength of 6 cut "123 456" to "123 45" before the space
      // went, and left five digits.
      expect(attr(tag, "maxLength")).toBeUndefined()
    }
  })

  test("a grouped code arrives as its six digits, and a seventh is not kept", () => {
    expect(codeDigits("123 456")).toBe("123456")
    expect(codeDigits("123-456")).toBe("123456")
    expect(codeDigits(" 12 34 56 ")).toBe("123456")
    expect(codeDigits("Your code is 123 456.")).toBe("123456")
    expect(codeDigits("1234567")).toBe("123456")
    expect(codeDigits("12a3")).toBe("123")
    expect(codeDigits("")).toBe("")
    expect(codeDigits("123 456 789")).toHaveLength(CODE_LENGTH)
  })

  test("centred digits of one width in both registers, with no spacing of its own", () => {
    const flow = attr(
      input(renderToStaticMarkup(h(OneTimeCodeInput, { value: "", onChange() {}, size: "flow" }))),
      "class",
    )
    const reading = attr(
      input(renderToStaticMarkup(h(OneTimeCodeInput, { value: "", onChange() {} }))),
      "class",
    )
    for (const classes of [flow, reading]) {
      expect(classes).toContain("numeric")
      expect(classes).toContain("text-center")
      expect(classes).not.toContain("tracking-")
    }
    expect(flow).toContain("h-14")
    expect(reading).toContain("h-11")
  })

  test("inside a Field it is named and described by it", () => {
    const html = renderToStaticMarkup(
      h(
        Field,
        { label: "Code", hint: "From your app" },
        h(OneTimeCodeInput, { value: "", onChange() {} }),
      ),
    )
    const tag = input(html)
    const id = attr(tag, "id")
    expect(id).toBeTruthy()
    expect(html).toContain(`for="${id}"`)
    expect(attr(tag, "aria-describedby")).toBeTruthy()
  })
})

describe("RecoveryCodes", () => {
  test("lists every code once; framed carries its own warning", () => {
    const codes = ["aaaa-bbbb", "cccc-dddd"]
    const plain = renderToStaticMarkup(h(RecoveryCodes, { codes, onDone() {} }))
    const framed = renderToStaticMarkup(h(RecoveryCodes, { codes, onDone() {}, framed: true }))
    for (const html of [plain, framed]) {
      for (const code of codes) expect(html.split(code)).toHaveLength(2)
      expect(html).toContain("I have saved them")
      expect(html).toContain("Copy all")
    }
    expect(plain).not.toContain("Save these recovery codes")
    expect(framed).toContain("Save these recovery codes")
  })
})
