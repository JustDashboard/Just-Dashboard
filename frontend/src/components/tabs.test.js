import { describe, expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { ViewControl, ViewTabs } from "./tabs"
import { Segments } from "./segments"
import { WindowPicker } from "./window-picker"
import { FilterChip } from "./chips"
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group"
import { Tabs, TabsContent } from "./ui/tabs"

// Every switcher is one shape (components/tabs-chips-segments.md): a capsule
// track and one lighter fill in it, under no outline and no underline.

const VIEWS = [
  { key: "traffic", label: "Traffic" },
  { key: "addresses", label: "Addresses", count: 3 },
]

const control = (selected) =>
  renderToStaticMarkup(h(ViewControl, { selected }, h("button", null, "View"))).match(
    /class="([^"]+)"/,
  )[1]
test("modes are pressed buttons without orphan tab panels", () => {
  const html = renderToStaticMarkup(
    h(ViewTabs, {
      mode: "buttons",
      label: "Display",
      views: VIEWS,
      value: "traffic",
      onValueChange: () => {},
    }),
  )
  expect(html).toContain('role="group"')
  expect(html).toContain('aria-pressed="true"')
  expect(html).toContain('aria-pressed="false"')
  expect(html).not.toContain('role="tab"')
})

test("log navigation keeps the nav element the phone layout replaces", () => {
  const html = renderToStaticMarkup(
    h(ViewTabs, {
      mode: "navigation",
      label: "Log mode",
      views: VIEWS,
      value: "traffic",
      onValueChange: () => {},
    }),
  )
  expect(html).toMatch(/<nav [^>]*aria-label="Log mode"/)
})

test("compact scrolling strips make room for a finger without growing standalone toolbar controls", () => {
  const props = {
    label: "Document views",
    views: VIEWS,
    size: "sm",
    value: "traffic",
    onValueChange: () => {},
  }
  const tabs = renderToStaticMarkup(h(ViewTabs, props))
  const modes = renderToStaticMarkup(h(ViewTabs, { ...props, mode: "buttons", className: "h-9" }))
  for (const html of [tabs, modes]) {
    expect(html.match(/pointer-coarse:h-11/g)).toHaveLength(VIEWS.length)
    expect(html.match(/pointer-coarse:min-w-11/g)).toHaveLength(VIEWS.length)
  }
  expect(modes).toContain("pointer-coarse:min-h-11")
  expect(control(true)).not.toContain("pointer-coarse:h-11")
})

describe("a view's tab", () => {
  test("the chosen one is a lighter fill, with no underline", () => {
    const chosen = control(true)
    expect(chosen).toContain("bg-chosen")
    expect(chosen).toContain("text-foreground")
    expect(chosen).not.toMatch(/border-b-2|border-brand|after:/)
  })

  test("at rest it is the muted ink, and the pointer gives it a face", () => {
    const rest = control(false)
    expect(rest).toContain("text-muted-foreground")
    expect(rest).toContain("hover:bg-track")
    expect(rest).not.toContain("bg-chosen")
  })

  test("the face sits 4px inside the tab, which keeps its strip's height and an inset ring", () => {
    const tab = control(true)
    expect(tab).toContain("h-10")
    expect(tab).toContain("rounded-full border-4 border-transparent bg-clip-padding")
    expect(tab).toContain("focus-ring-inset")
  })

  test("under forced colours the chosen one is the system's selection, and only there", () => {
    const marker = [
      "forced-colors:bg-[Highlight]",
      "forced-colors:text-[HighlightText]",
      "forced-colors:forced-color-adjust-none",
      "forced-colors:[--ring:Highlight]",
    ]
    const chosen = control(true).split(" ")
    for (const one of marker) expect(chosen).toContain(one)
    // The gap the ring lands in is the page's colour there, not a painted border.
    expect(chosen).toContain("forced-colors:border-[Canvas]")
    expect(chosen).not.toContain("forced-colors:border-0")
    const rest = control(false)
    expect(rest).not.toContain("Highlight")
    // Normal colours keep the face with no outline.
    expect(
      chosen.filter((one) => /(^|:)outline-/.test(one) && !one.startsWith("forced-colors:")),
    ).toEqual([])

    const html = renderToStaticMarkup(
      h(ViewTabs, {
        label: "Views of ens3",
        views: VIEWS,
        value: "traffic",
        onValueChange: () => {},
      }),
    )
    for (const one of marker) expect(html).toContain(`data-[state=active]:${one}`)
  })

  test("a strip is one track, and the fill in it steps aside for the sliding one", () => {
    const strips = [
      h(ViewTabs, { label: "Views", views: VIEWS, value: "traffic", onValueChange: () => {} }),
      h(ViewTabs, {
        mode: "buttons",
        label: "Display",
        views: VIEWS,
        value: "traffic",
        onValueChange: () => {},
      }),
    ].map((strip) => renderToStaticMarkup(strip))
    for (const html of strips) {
      expect(html.match(/ bg-track /g)).toHaveLength(1)
      expect(html).not.toContain("border-hairline")
      expect(html).toContain("[[data-slot$=-face]~&amp;]:")
      // The sliding fill is measured in a browser, so the markup has none yet.
      expect(html).not.toContain('data-slot="chosen-face"')
    }
  })

  test("ViewTabs draws the same face from Radix's own state", () => {
    const html = renderToStaticMarkup(
      h(ViewTabs, {
        label: "Views of ens3",
        views: VIEWS,
        value: "traffic",
        onValueChange: () => {},
      }),
    )
    expect(html).toContain("data-[state=active]:bg-chosen")
    expect(html).toContain("data-[state=inactive]:hover:bg-track")
    expect(html).not.toMatch(/border-b-2|border-brand/)
  })
})

describe("a strip's tab semantics", () => {
  const strip = (views, extra) =>
    renderToStaticMarkup(
      h(
        ViewTabs,
        { label: "Views of api", views, value: views[0].key, onValueChange: () => {}, ...extra },
        h(TabsContent, { value: views[0].key }, "the view"),
      ),
    )
  const attr = (html, name) =>
    [...html.matchAll(new RegExp(`${name}="([^"]*)"`, "g"))].map((m) => m[1])

  test("every panel is labelled by a tab that is there", () => {
    const html = strip(VIEWS)
    expect(html).toContain('role="tablist"')
    expect(html).toContain('role="tabpanel"')
    const labelledBy = attr(html, "aria-labelledby")
    expect(labelledBy).toHaveLength(1)
    expect(attr(html, "id")).toContain(labelledBy[0])
  })

  test("one view draws no strip, and its panel is a plain box labelled by nothing missing", () => {
    const html = strip([{ key: "grants", label: "Roles" }], { hideWhenSingle: true })
    expect(html).not.toContain('role="tablist"')
    expect(html).not.toContain('role="tab"')
    expect(html).not.toContain('role="tabpanel"')
    // Not a second landmark round what the view holds, which names itself.
    expect(html).not.toContain("role=")
    expect(html).not.toContain("aria-label")
    expect(html).not.toContain("tabindex")
    expect(html).toContain("the view")
  })

  test("one view without hideWhenSingle keeps its tab, which labels the panel", () => {
    const html = strip([{ key: "grants", label: "Roles" }])
    expect(html).toContain('role="tab"')
    expect(attr(html, "id")).toContain(attr(html, "aria-labelledby")[0])
  })

  test("a strip of its own inside a lone view's panel is tabs again", () => {
    const html = renderToStaticMarkup(
      h(
        ViewTabs,
        {
          label: "Views of api",
          views: [{ key: "grants", label: "Roles" }],
          value: "grants",
          onValueChange: () => {},
          hideWhenSingle: true,
        },
        h(
          TabsContent,
          { value: "grants" },
          h(Tabs, { value: "inner" }, h(TabsContent, { value: "inner" }, "inner")),
        ),
      ),
    )
    // The inner one is a tab panel again; the lone one round it is not.
    expect(html.match(/role="tabpanel"/g)).toHaveLength(1)
    expect(html.match(/aria-labelledby="[^"]*"/g)).toHaveLength(1)
  })
})

describe("a segmented control", () => {
  test("a chart's one scrollable track spells out its short windows", () => {
    const html = renderToStaticMarkup(
      h(WindowPicker, {
        value: "1",
        onChange() {},
        windows: [
          { value: "1", label: "1h", ariaLabel: "Last hour" },
          { value: "24", label: "24h", ariaLabel: "Last 24 hours" },
        ],
      }),
    )
    expect(html.match(/data-slot="toggle-group-scroll"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="How far back the charts reach"')
    expect(html).toMatch(/aria-label="Last hour"[^>]*>1h</)
    expect(html).toMatch(/aria-label="Last 24 hours"[^>]*>24h</)
    expect(html).toContain("w-max max-w-none shrink-0")
  })

  test("is one track, with each chosen segment its own fill until the sliding one is measured", () => {
    const html = renderToStaticMarkup(
      h(Segments, {
        label: "Severity",
        value: "warning",
        onChange: () => {},
        options: [
          { value: "warning", label: "Warning" },
          { value: "critical", label: "Critical" },
        ],
      }),
    )
    expect(html).toMatch(/ bg-track [^"]* p-0\.75/)
    expect(html).toContain("data-[state=on]:bg-chosen")
    // No line round the answer: it was louder than the answer.
    expect(html).not.toMatch(/data-\[state=on\]:(border-border-strong|bg-popover)/)
    // 32px: a 24px segment in the track's 1px clear edge and 3px of padding.
    expect(html).toContain("h-6 pointer-coarse:h-8")
    expect(html).not.toContain('data-slot="toggle-group-face"')
  })

  test("inline keeps its 24px with a 2px track round an 18px segment", () => {
    const html = renderToStaticMarkup(
      h(Segments, {
        label: "Compare with",
        size: "inline",
        value: "current",
        onChange: () => {},
        options: [
          { value: "current", label: "Now" },
          { value: "previous", label: "Before it" },
        ],
      }),
    )
    expect(html).toContain("p-0.5")
    expect(html).not.toContain("p-0.75")
    expect(html).toContain("h-4.5")
  })

  test("a group with spacing stays separate controls, not a track", () => {
    const html = renderToStaticMarkup(
      h(
        ToggleGroup,
        { type: "single", variant: "outline", size: "sm", spacing: 1, "aria-label": "Runs" },
        h(ToggleGroupItem, { value: "hourly" }, "Hourly"),
      ),
    )
    expect(html).not.toContain("p-0.75")
    expect(html).toContain('data-spacing="1"')
  })
})

describe("a filter chip", () => {
  test("is a flat capsule, and chosen it takes the chosen fill over its own, with no outline", () => {
    const chosen = renderToStaticMarkup(h(FilterChip, { selected: true }, "Errors"))
    expect(chosen).toContain("rounded-full border border-transparent bg-fill")
    expect(chosen).toContain("bg-[linear-gradient(var(--chosen)_0_0)] text-foreground")
    expect(chosen).not.toMatch(/border-border-strong|bg-accent/)
    const rest = renderToStaticMarkup(h(FilterChip, { selected: false }, "Errors"))
    expect(rest).toContain("bg-fill")
    expect(rest).not.toContain("--chosen")
  })
})
