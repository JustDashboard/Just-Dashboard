import { expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { INLINE_LINK, TextLink } from "./inline-link"

const link = (href, props = {}) => renderToStaticMarkup(h(TextLink, { href, ...props }, "Details"))

test("a route in a sentence keeps its fragment, underline and keyboard outline", () => {
  const html = link("/deploy/7/settings/runtime#health-checks", { className: "hit-area" })
  expect(html).toContain('href="/deploy/7/settings/runtime#health-checks"')
  expect(html).not.toContain("target=")
  const classes = html.match(/class="([^"]+)"/)[1].split(" ")
  expect(classes).toContain("hit-area")
  for (const name of INLINE_LINK.split(" ")) expect(classes).toContain(name)
  expect(classes).toContain("underline")
  expect(classes).toContain("focus-ring")
})

test("only a web address opens beside the dashboard", () => {
  const web = link("https://example.test/guide")
  expect(web).toContain('target="_blank"')
  expect(web).toContain('rel="noreferrer"')
  const mail = link("mailto:ops@example.test")
  expect(mail).toContain('href="mailto:ops@example.test"')
  expect(mail).not.toContain("target=")
})
