import { expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { RunStrip } from "./outcome-strip"

const render = (items) => renderToStaticMarkup(createElement(RunStrip, { items }))

test("a run strip reads into the present without reordering the list it came from", () => {
  const items = Object.freeze([
    { key: "3", title: "Newest", tone: "running" },
    { key: "2", title: "Rolled back", tone: "warning" },
    { key: "1", title: "Oldest", tone: "danger" },
  ])
  const html = render(items)
  expect(html).toContain('aria-label="Last 3 runs: 1 failed"')
  expect(html).toMatch(/Oldest.*Rolled back.*Newest/)
  expect(render([])).toBe("")
})
