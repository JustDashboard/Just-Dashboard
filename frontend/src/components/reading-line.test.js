import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ReadingLine } from "./reading-line"

const draw = (props) =>
  renderToStaticMarkup(
    createElement(ReadingLine, {
      mark: null,
      name: "CPU",
      children: "12%",
      hint: "4 cores",
      ...props,
    }),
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
    expect(html).toMatch(/<span aria-hidden="true" class="eyebrow[^"]*">CPU<\/span>/)
  })

  test("a link with no label wraps the line, and its words are its name", () => {
    const html = draw({ href: "/metrics" })
    expect(html).toMatch(/^<a [^>]*data-slot="reading-line"/)
    expect(html).not.toContain("aria-label")
    expect(html).not.toContain("aria-hidden")
  })
})
