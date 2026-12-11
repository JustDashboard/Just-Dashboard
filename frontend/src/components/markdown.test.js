import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Markdown } from "./markdown"

// Where the links of a body open: a new tab unless the caller asks for this one.

// Every kind of link a body draws: written, a reference, a mention, an address in angle
// brackets and a bare one, an HTML anchor, and a picture left as its link, in a line and alone.
const SOURCE = [
  "See [the guide](https://example.com/guide), #12 and @mira-dev.",
  'Also <https://example.com/auto>, https://example.com/bare and <a href="https://example.com/html">html</a>.',
  "A ![dot](https://example.com/dot.png) in words.",
  "",
  "![a chart](https://example.com/chart.png)",
].join("\n")

const HREFS = [
  "https://example.com/guide",
  "https://github.com/northwind/api/issues/12",
  "https://github.com/mira-dev",
  "https://example.com/auto",
  "https://example.com/bare",
  "https://example.com/html",
  "https://example.com/dot.png",
  "https://example.com/chart.png",
]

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
    expect(links.map((link) => /href="([^"]*)"/.exec(link)?.[1])).toEqual(HREFS)
    for (const link of links) expect(link).toContain('target="_blank"')
  })

  test("open in this tab for a caller that asks, with no opener and no arrow out", () => {
    const html = draw({ sameTab: true })
    const links = anchors(html)
    expect(links.map((link) => /href="([^"]*)"/.exec(link)?.[1])).toEqual(HREFS)
    for (const link of links) {
      expect(link).not.toContain("target=")
      expect(link).toContain('rel="noopener noreferrer"')
    }
    // The picture that stays a link says its words, without the outward glyph.
    expect(html).not.toContain("<svg")
  })
})

describe("Markdown's resolve", () => {
  test("makes a scheme-less reference whole where it draws a link or a picture, and leaves code", () => {
    const resolve = (ref, kind) =>
      `https://github.com/northwind/api/${kind === "image" ? "raw" : "blob"}/main/${ref}`
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        source: "[setup](docs/setup.md) `[code](docs/code.md)` ![shot](shot.png)",
        resolve,
        sameTab: true,
      }),
    )
    expect(anchors(html)[0]).toContain(
      'href="https://github.com/northwind/api/blob/main/docs/setup.md"',
    )
    expect(html).toContain("[code](docs/code.md)")
    expect(html).not.toContain("blob/main/docs/code.md")
    // A picture is fetched through the forge media reader, as one written whole is.
    expect(html).toContain(
      `src="/api/v1/git/github/media?url=${encodeURIComponent("https://github.com/northwind/api/raw/main/shot.png")}"`,
    )
  })
})
