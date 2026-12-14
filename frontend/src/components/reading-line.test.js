import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ReadingLine } from "./reading-line"

const draw = (props) =>
  renderToStaticMarkup(
    createElement(ReadingLine, { mark: null, name: "CPU", hint: "4 cores", ...props }, "12%"),
  )

describe("ReadingLine", () => {
  test("a named link is laid over the line, empty, and described by the reading", () => {
    const html = draw({ href: "/metrics", label: "CPU on Metrics" })
    // The link holds none of the line's words, so its name is the label alone (WCAG 2.5.3).
    expect(html).toMatch(/<a [^>]*aria-label="CPU on Metrics"[^>]*><\/a>/)
    expect(html).toMatch(/^<div data-slot="reading-line"/)
    const described = html.match(/aria-describedby="([^"]+)"/)?.[1]
    expect(described).toBeTruthy()
    expect(html).toContain(`id="${described}"`)
    // The label says the measure's name, so the eyebrow is not read twice.
    expect(html).toMatch(/<span id="[^"]+" aria-hidden="true" class="eyebrow[^"]*">CPU<\/span>/)
  })

  test("a label that leaves the eyebrow's words out keeps them readable", () => {
    const html = draw({ href: "/metrics", label: "Open Metrics" })
    expect(html).toMatch(/<span id="[^"]+" class="eyebrow[^"]*">CPU<\/span>/)
  })

  test("a pressed line with no label is named by its own words, never by none", () => {
    // The type asks for a label beside `onPress`; this is a caller it does not reach.
    const html = draw({ onPress: () => {} })
    const button = html.match(/<button [^>]*><\/button>/)?.[0]
    expect(button).toBeTruthy()
    expect(button).not.toContain("aria-label=")
    const ids = button.match(/aria-labelledby="([^"]+)"/)?.[1].split(" ")
    expect(ids).toHaveLength(2)
    expect(html).toMatch(new RegExp(`id="${ids[0]}"[^>]*>CPU<`))
    expect(html).toMatch(new RegExp(`id="${ids[1]}"[^>]*>.*12%.*4 cores`))
    // Its words are its name, so none of them is hidden.
    expect(html).not.toContain("aria-hidden")
  })

  test("a pressed line with a label is named by it", () => {
    const html = draw({ onPress: () => {}, label: "Show only CPU" })
    expect(html).toMatch(/<button [^>]*aria-label="Show only CPU"[^>]*><\/button>/)
    expect(html).not.toContain("aria-labelledby")
  })

  test("a link with no label wraps the line, and its words are its name", () => {
    const html = draw({ href: "/metrics" })
    expect(html).toMatch(/^<a [^>]*data-slot="reading-line"/)
    expect(html).not.toContain("aria-label")
    expect(html).not.toContain("aria-hidden")
  })
})
