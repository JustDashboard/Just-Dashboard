import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { BackLink } from "./page"

describe("the way back", () => {
  test("is the page frame's one BackLink", () => {
    const html = renderToStaticMarkup(
      createElement(BackLink, { href: "/docker/containers" }, "Containers"),
    )
    expect(html).toContain('href="/docker/containers"')
    // The arrow is not read out, and a long list name ends in an ellipsis.
    expect(html).toContain('aria-hidden="true"')
    expect(html).toMatch(/<span class="truncate">Containers<\/span>/)
  })
})
