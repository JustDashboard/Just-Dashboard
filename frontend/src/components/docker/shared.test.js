import { expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { hueFor, LANES } from "@/lib/hue"
import { BulkNames, ProjectDot } from "./shared"

test("a confirmation names the first eight in list order and reports the exact remainder", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ label: `web-${i + 1}` }))
  const summary = (count) =>
    renderToStaticMarkup(
      h(BulkNames, { rows: rows.slice(0, count), name: (row) => row.label }),
    ).replace(/<[^>]+>/g, "")
  expect(summary(1)).toBe("web-1")
  const first = "web-1, web-2, web-3, web-4, web-5, web-6, web-7, web-8"
  expect(summary(8)).toBe(first)
  expect(summary(9)).toBe(first + " and 1 more")
  expect(summary(12)).toBe(first + " and 4 more")
})

test("the project keeps its lane colour in filters and rows without repeating its name", () => {
  for (const large of [false, true]) {
    const mark = renderToStaticMarkup(h(ProjectDot, { name: "compose-test", large }))
    expect(mark).toContain(hueFor("compose-test", LANES))
    expect(mark).toContain('aria-hidden="true"')
    expect(mark).toContain(large ? "size-2" : "size-1.5")
  }
})
