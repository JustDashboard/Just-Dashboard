import { describe, expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  Pane,
  Panel,
  PanelBody,
  PanelFooter,
  PanelHeader,
  PanelToolbar,
  PaneSection,
} from "./panel"
import { ChartPanel } from "./chart-panel"
import { Section } from "./section"
import { FormSection, FormSections } from "./form"
import { ReadingLines } from "./reading-line"

// The section head's contract, read from its markup: one look at every level,
// the count and the way on at the end of the line, outside the heading.

const classOf = (html, tag) => html.match(new RegExp(`<${tag} class="([^"]*)"`))?.[1]

describe("PanelHeader", () => {
  test("level 3 renders an h3 a step smaller than the h2", () => {
    const two = renderToStaticMarkup(h(PanelHeader, { title: "Ports" }))
    const three = renderToStaticMarkup(h(PanelHeader, { title: "Ports", level: 3 }))
    expect(three).toContain("<h3")
    expect(three).not.toContain("<h2")
    expect(classOf(two, "h2")).toContain("text-title")
    expect(classOf(three, "h3")).toBe(classOf(two, "h2").replace("text-title", "text-sm"))
  })

  test("the title is the surface title at 600", () => {
    const html = renderToStaticMarkup(h(PanelHeader, { title: "Ports" }))
    expect(classOf(html, "h2")).toContain("text-title")
    expect(classOf(html, "h2")).toContain("font-semibold")
    expect(classOf(html, "h2")).not.toContain("font-medium")
    expect(html).not.toContain("border-b")
  })

  test("the count is numeric hint text at the end, before the actions, outside the heading", () => {
    const html = renderToStaticMarkup(
      h(PanelHeader, { title: "Ports", count: 12, actions: h("button", null, "Add") }),
    )
    const count = html.match(/<span data-slot="panel-count" class="([^"]*)">12<\/span>/)
    expect(count).toBeTruthy()
    expect(count[1]).toContain("numeric")
    expect(count[1]).toContain("text-hint")
    expect(html.indexOf("panel-count")).toBeGreaterThan(html.indexOf("</h2>"))
    expect(html.indexOf("panel-count")).toBeLessThan(html.indexOf("<button"))
  })

  test("a count of zero is drawn; no count draws no end", () => {
    expect(renderToStaticMarkup(h(PanelHeader, { title: "Ports", count: 0 }))).toContain(
      ">0</span>",
    )
    expect(renderToStaticMarkup(h(PanelHeader, { title: "Ports" }))).not.toContain("panel-count")
  })

  test("the link is a SectionLink, last at the end", () => {
    const html = renderToStaticMarkup(
      h(PanelHeader, {
        title: "Resources",
        link: { href: "/metrics", label: "All metrics" },
        actions: h("button", null, "Refresh"),
      }),
    )
    expect(html).toMatch(
      /<a[^>]*href="\/metrics"[^>]*data-slot="section-link"|<a[^>]*data-slot="section-link"[^>]*href="\/metrics"/,
    )
    expect(html).toContain("hit-area")
    expect(html).toContain("All metrics")
    expect(html.indexOf("section-link")).toBeGreaterThan(html.indexOf("<button"))
  })

  test("plain draws the plain head without a panel around it", () => {
    const html = renderToStaticMarkup(h(PanelHeader, { title: "Facts", plain: true }))
    expect(html).toContain("px-0")
    expect(html).toContain("pb-3")
    expect(html).not.toContain("border-b")
  })
})

describe("Section and FormSection draw the one head", () => {
  test("Section's head is the plain PanelHeader, with its count", () => {
    const html = renderToStaticMarkup(h(Section, { title: "Resources", count: 4 }, "body"))
    expect(html).toContain('data-slot="panel-header"')
    expect(classOf(html, "h2")).toContain("font-semibold")
    expect(classOf(html, "h2")).toContain("text-title")
    expect(html).not.toContain("border-b")
    expect(html).toContain('data-slot="panel-count"')
  })

  test("a panel's head inside a Section is one rank down without being told", () => {
    const inside = renderToStaticMarkup(
      h(Section, { title: "Resources" }, h(PanelHeader, { title: "Memory" })),
    )
    expect(classOf(inside, "h2")).toContain("text-title")
    expect(classOf(inside, "h3")).toContain("text-sm")
  })

  test("FormSection is an h3 in a dialog and an h2 as a page's section", () => {
    const part = renderToStaticMarkup(h(FormSection, { title: "Ports" }, "fields"))
    const page = renderToStaticMarkup(h(FormSection, { title: "Build", aside: true }, "fields"))
    expect(part).toContain('data-slot="panel-header"')
    expect(part).not.toContain("border-b")
    expect(page).not.toContain("border-b")
    expect(part).toContain("<h3")
    expect(page).toContain("<h2")
    // The dialog's own title is the size a page's section is, so its parts are a step under it.
    expect(classOf(part, "h3")).toBe(classOf(page, "h2").replace("text-title", "text-sm"))
  })
})

describe("Panel", () => {
  test("a panel is plain until its caller asks for a group", () => {
    const draw = (props) =>
      renderToStaticMarkup(h(Panel, props, h(PanelBody, { flush: true, scroll: true }, "Rows")))
    const plain = draw(null)
    expect(draw({ framed: false })).toBe(plain)
    expect(plain).toContain("data-plain")
    expect(plain).not.toContain("data-framed")
    expect(plain).not.toContain("bg-card")
    const framed = draw({ framed: true })
    expect(framed).toContain("data-framed")
    expect(framed).not.toContain("data-plain")
    expect(framed).toContain("rounded-group border border-transparent bg-card")
    expect(framed).not.toContain("shadow")
    // A frame can come and go as a reading lands. The body still owns the scroll.
    expect(framed.slice(framed.indexOf(">"))).toBe(plain.slice(plain.indexOf(">")))
  })

  test("a panel you press answers with its ground, and only that one does", () => {
    const link = renderToStaticMarkup(h(Panel, { framed: true, interactive: true }))
    expect(link).toContain("hover:bg-muted")
    expect(link).not.toContain("hover:border")
    expect(renderToStaticMarkup(h(Panel, { framed: true }))).not.toContain("hover:")
  })

  test("its head, filters and foot draw no line and no strip", () => {
    const html = renderToStaticMarkup(
      h(
        Panel,
        { framed: true },
        h(PanelHeader, { title: "Ports" }),
        h(PanelToolbar, null, "filters"),
        h(PanelFooter, null, "12 ports"),
      ),
    )
    expect(html).not.toMatch(/border-[tb]\b|bg-surface-header/)
  })
})

describe("a group holds no second group", () => {
  const inside = (child) =>
    renderToStaticMarkup(h(Panel, { framed: true }, child)).replace(/^<section[^>]*>/, "")

  test("a framed panel in a group is plain, on the group's own ground", () => {
    const html = inside(h(Panel, { framed: true }, "Rows"))
    expect(html).toContain("data-plain")
    expect(html).not.toContain("rounded-group")
    // A table's sticky head inside it is opaque in this colour.
    expect(html).toContain("--panel-ground:var(--card)")
  })

  test("a pane, a settings section and a run of readings join it", () => {
    expect(inside(h(Pane, null, "Rows"))).toContain("data-flush")
    for (const child of [
      h(Pane, null, "Rows"),
      h(ReadingLines, null, "Readings"),
      h(FormSections, null, h(FormSection, { aside: true, title: "Source" }, "Fields")),
    ])
      expect(inside(child)).not.toContain("rounded-group")
  })

  test("on the page each section of a form is a group; in a group a hairline parts them", () => {
    const form = h(FormSections, null, h(FormSection, { aside: true, title: "Source" }, "Fields"))
    const page = renderToStaticMarkup(form)
    expect(page).toContain("space-y-3.5")
    expect(page).toContain("rounded-group")
    expect(page).not.toContain("divide-y")
    expect(inside(form)).toContain("divide-y divide-hairline")
  })
})

describe("ChartPanel", () => {
  test("the first readings arrive in the same plain frame as the empty window", () => {
    const series = [{ key: "n", label: "Readings", color: "var(--color-primary)" }]
    const draw = (rows) => renderToStaticMarkup(h(ChartPanel, { title: "Readings", rows, series }))
    for (const empty of [draw([]), draw([{ ts: 1 }])]) {
      expect(empty).toContain("data-plain")
      expect(empty).toContain("Nothing recorded in this window.")
      expect(empty).not.toContain("border-dashed")
      expect(empty).not.toContain("animate-rise")
    }
    const plotted = draw([
      { ts: 1, n: 1 },
      { ts: 2, n: 2 },
    ])
    expect(plotted).toContain("data-plain")
    expect(plotted).not.toContain("data-framed")
    expect(plotted).toContain("animate-rise")
    expect(plotted).not.toContain("Nothing recorded in this window.")
  })
})

describe("PaneSection", () => {
  test("an eyebrow h3 named for its region, with its count and aside", () => {
    const html = renderToStaticMarkup(
      h(PaneSection, { title: "Ports", count: 3, aside: h("button", null, "Copy") }, "rows"),
    )
    expect(html).toContain('aria-label="Ports"')
    expect(html).toMatch(/<h3[^>]*><span class="eyebrow[^"]*">Ports<\/span>/)
    expect(html).toContain(">3</span>")
    expect(html).not.toContain("border")
    expect(html).toContain("<button>Copy</button>")
  })
})
