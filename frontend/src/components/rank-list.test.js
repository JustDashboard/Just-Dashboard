import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { RankList, RankSkeleton, SplitBar, splitWidths } from "./rank-list"

const PARTS = [
  { key: "string", count: 600, color: "var(--chart-1)", label: "String", figure: "600" },
  { key: "hash", count: 399, color: "var(--chart-2)", label: "Hash", figure: "399" },
  { key: "stream", count: 1, color: "var(--chart-3)", label: "Stream", figure: "1" },
  { key: "set", count: 0, color: "var(--chart-4)", label: "Set", figure: "0" },
]

const draw = (props) => renderToStaticMarkup(createElement(SplitBar, { label: "Keys", ...props }))

describe("splitWidths", () => {
  test("the parts fill the bar in the order given, and an empty part is left out", () => {
    const widths = splitWidths(PARTS, { minShare: 0 })
    expect(widths.map((part) => part.key)).toEqual(["string", "hash", "stream"])
    expect(widths.reduce((n, part) => n + part.width, 0)).toBeCloseTo(100, 6)
    expect(widths[0].width).toBeCloseTo(60, 6)
  })

  test("a sliver is kept to a percent of the bar, taken back out of the others", () => {
    const widths = splitWidths([
      { key: "a", count: 9999, color: "x" },
      { key: "b", count: 1, color: "y" },
    ])
    expect(widths[1].width).toBeGreaterThan(0.98)
    expect(widths.reduce((n, part) => n + part.width, 0)).toBeCloseTo(100, 6)
  })

  test("against a larger total the parts leave the rest of the track", () => {
    const widths = splitWidths(
      [
        { key: "in", count: 20, color: "x" },
        { key: "out", count: 5, color: "y" },
      ],
      { total: 100 },
    )
    expect(widths.map((part) => part.width)).toEqual([20, 5])
  })

  test("nothing at all is no parts", () => {
    expect(splitWidths([{ key: "a", count: 0, color: "x" }])).toEqual([])
  })
})

describe("SplitBar", () => {
  test("without a legend it is the bar alone, named for a screen reader", () => {
    const html = draw({ parts: PARTS })
    expect(html).toContain('data-slot="split-bar"')
    expect(html).toContain('role="img"')
    expect(html).toContain('aria-label="Keys"')
    expect(html).not.toContain("split-legend")
    // One gap, the shared one.
    expect(html).toContain("gap-0.5")
  })

  test("a static legend names each part with its figure, and presses nothing", () => {
    const html = draw({ parts: PARTS, legend: "static" })
    expect(html).toContain('data-slot="split-legend"')
    for (const name of ["String", "Hash", "Stream"]) expect(html).toContain(`>${name}</span>`)
    // A part with nothing in it is not named under a bar it has no width in.
    expect(html).not.toContain(">Set</span>")
    expect(html).not.toContain("<button")
  })

  test("a pick legend is a button per part, pressed for the one picked", () => {
    const html = draw({ parts: PARTS, legend: "pick", picked: "hash", onPick: () => {} })
    expect(html.match(/<button/g)).toHaveLength(3)
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>).)*>Hash</)
  })

  test("an entry keeps the words it shows as its name, and says what a press does after them", () => {
    const parts = PARTS.map((part) => ({ ...part, pickLabel: `show only ${part.key} keys` }))
    const html = draw({ parts, legend: "pick", onPick: () => {} })
    const entries = html.match(/<button.*?<\/button>/g)
    expect(entries.every((entry) => !entry.includes("aria-label="))).toBe(true)
    expect(entries.some((entry) => entry.includes(">, show only hash keys</span>"))).toBe(true)
  })

  test("a small bar is four pixels, and the gap can be left off", () => {
    const html = draw({ parts: PARTS, size: "sm", gap: false })
    expect(html).toContain("h-1")
    expect(html).not.toContain("gap-0.5")
  })

  test("an empty whole is the track", () => {
    const html = draw({ parts: [] })
    expect(html).toContain("bg-meter-track")
  })
})

describe("RankList", () => {
  test("essential hints keep their own line and reserve it while loading", () => {
    const items = [{ key: "a", label: "orders", hint: "Read by reporting-replica", value: "8 MB" }]
    const draw = (wrapHint) => renderToStaticMarkup(createElement(RankList, { items, wrapHint }))
    const wait = (wrapHint) =>
      renderToStaticMarkup(createElement(RankSkeleton, { rows: 1, pressable: false, wrapHint }))
    expect(draw(true)).toMatch(/wrap-anywhere[^>]*>Read by reporting-replica/)
    expect(draw()).toMatch(/truncate[^>]*>Read by reporting-replica/)
    expect(wait(true)).toContain("@max-3xs/ranks:h-16")
    expect(wait(true).match(/data-slot="skeleton"/g)).toHaveLength(3)
    expect(wait().match(/data-slot="skeleton"/g)).toHaveLength(2)
  })

  test("loading rows reserve touch height only for a list with actions", () => {
    const drawRows = (props) =>
      renderToStaticMarkup(createElement(RankSkeleton, { rows: 3, ...props }))
    expect(drawRows({}).match(/pointer-coarse:h-11/g)).toHaveLength(3)
    expect(drawRows({ pressable: false })).not.toContain("pointer-coarse:h-11")
  })

  test("only the actual press remembers a place in a workspace", () => {
    const row = { label: "caddy", value: "4%" }
    const html = renderToStaticMarkup(
      createElement(RankList, {
        items: [
          { ...row, key: "a", workspaceItem: "a", href: "/processes/3301" },
          { ...row, key: "b", workspaceItem: "b", href: "/processes/3302", title: "Open caddy" },
          { ...row, key: "c", workspaceItem: "c", onClick: () => {}, title: "Find caddy" },
          { ...row, key: "d", workspaceItem: "d" },
          { ...row, key: "e", href: "/processes/3303" },
        ],
      }),
    )
    expect(html.match(/data-workspace-item=/g)).toHaveLength(3)
    expect(html).toMatch(/<a [^>]*data-workspace-item="a"/)
    expect(html).toMatch(/<a [^>]*data-workspace-item="b"/)
    expect(html).toMatch(/<button [^>]*data-workspace-item="c"/)
  })

  test("a row's share is said the way lib/format says one, and the old name still says it", () => {
    const html = renderToStaticMarkup(
      createElement(RankList, {
        items: [
          { key: "a", label: "/", value: "996", share: 0.996 },
          { key: "b", label: "/health", value: "4", share: 0.004 },
          { key: "c", label: "/login", value: "0" },
        ],
      }),
    )
    const shares = [...html.matchAll(/data-slot="rank-share"[^>]*>([^<]*)</g)].map((m) => m[1])
    expect(shares).toEqual(["&gt;99%", "&lt;1%", ""])
  })

  test("a titled row lays an empty press over its words; an untitled one wraps them", () => {
    const html = renderToStaticMarkup(
      createElement(RankList, {
        items: [
          {
            key: "a",
            label: "caddy",
            hint: "3301",
            value: "4%",
            href: "/processes/3301",
            title: "Open caddy, process 3301",
          },
          { key: "b", label: "/health", value: "4", onClick: () => {} },
        ],
      }),
    )
    // Named by its title alone, the press holds none of the words it shows
    // (WCAG 2.5.3), and the words are not read a second time after it.
    expect(html).toMatch(
      /<a [^>]*data-slot="rank-press"[^>]*aria-label="Open caddy, process 3301"[^>]*><\/a>/,
    )
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>caddy<\/span>/)
    // The hint is not in the title, so it is read after the press rather than lost.
    expect(html).toMatch(/<span class="[^"]*text-micro[^"]*">3301<\/span>/)
    // Without a title the words are the button's name, inside it.
    expect(html).toMatch(/<button type="button"[^>]*>(?:(?!<\/button>).)*\/health/)
    expect(html.match(/data-slot="rank-press"/g)).toHaveLength(1)
  })
  test("a title that leaves the row's words out keeps them readable, and a tip is shown over the press, not read", () => {
    const html = renderToStaticMarkup(
      createElement(RankList, {
        items: [
          {
            key: "a",
            label: "postgres",
            href: "/processes",
            title: "Open Processes",
            tip: "Open Processes\npostgres · 3301",
            value: "4%",
          },
        ],
      }),
    )
    expect(html).toMatch(/<span class="[^"]*font-id[^"]*">postgres<\/span>/)
    expect(html).not.toContain('aria-hidden="true" class="max-w-full')
    // The tip is on the box round the press, so it is not read as the press's
    // description (the name and the hint again); the press has no title then.
    expect(html).toMatch(/<div title="Open Processes\npostgres · 3301" class="[^"]*relative/)
    expect(html).toMatch(/<a data-slot="rank-press" aria-label="Open Processes"/)
    expect(html).not.toMatch(/data-slot="rank-press"[^>]*title=/)
  })
  test("a label drawn by a component is hidden under a title that says it only where the row says what it shows", () => {
    function Drawn({ text }) {
      return createElement("span", null, text)
    }
    const html = renderToStaticMarkup(
      createElement(RankList, {
        items: [
          {
            key: "a",
            label: createElement(Drawn, { text: "GET /api/<*>" }),
            shows: "GET /api/<*>",
            title: "GET /api/<*>: show its lines in History",
            onClick: () => {},
            value: "4",
          },
          {
            key: "b",
            label: createElement(Drawn, { text: "deadlock detected" }),
            title: "deadlock detected: show its lines in History",
            onClick: () => {},
            value: "2",
          },
        ],
      }),
    )
    // Said by the press's name, the first is not read a second time after it.
    expect(html).toMatch(
      /<span aria-hidden="true"[^>]*><span>GET \/api\/&lt;\*&gt;<\/span><\/span>/,
    )
    // Without `shows` a component's words cannot be known, so they stay readable.
    expect(html).toMatch(/<span class="[^"]*font-id[^"]*"><span>deadlock detected<\/span><\/span>/)
  })
})
