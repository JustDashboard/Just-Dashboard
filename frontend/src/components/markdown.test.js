import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Markdown } from "./markdown"

// Where the links of a body open: a new tab unless the caller asks for this one.

const SOURCE = [
  "See [the guide](https://example.com/guide), #12 and @mira-dev.",
  "",
  "![a chart](https://example.com/chart.png)",
].join("\n")

const draw = (props = {}) =>
  renderToStaticMarkup(
    createElement(Markdown, {
      source: SOURCE,
      repoUrl: "https://github.com/northwind/api",
      ...props,
    }),
  )

const anchors = (html) => [...html.matchAll(/<a\b[^>]*>/g)].map((match) => match[0])

describe("Markdown's links", () => {
  test("open a new tab by default, as every surface had them", () => {
    const links = anchors(draw())
    // The guide, the reference, the mention and the picture left as its link.
    expect(links).toHaveLength(4)
    for (const link of links) expect(link).toContain('target="_blank"')
  })

  test("open in this tab for a caller that asks, with no opener and no arrow out", () => {
    const html = draw({ sameTab: true })
    const links = anchors(html)
    expect(links).toHaveLength(4)
    for (const link of links) {
      expect(link).not.toContain("target=")
      expect(link).toContain('rel="noopener noreferrer"')
    }
    expect(links.map((link) => /href="([^"]*)"/.exec(link)?.[1])).toEqual([
      "https://example.com/guide",
      "https://github.com/northwind/api/issues/12",
      "https://github.com/mira-dev",
      "https://example.com/chart.png",
    ])
    // The picture that stays a link says its words, without the outward glyph.
    expect(html).not.toContain("<svg")
  })
})
