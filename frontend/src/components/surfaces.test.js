import { describe, expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime"
import { ChoiceCard } from "./choice-card"
import { JOINED_PART, JoinedBar } from "./joined-bar"
import { InGroup } from "./panel"
import { PickSurface } from "./pick-surface"
import { rowChosen } from "./row-list"
import { Tile, TILE } from "./tile"

// The small surfaces a page is built from, read from their markup: what says a
// thing can be picked, what says it is chosen, and that forced colours, which
// paint no ground, still say both.

const draw = (...args) => renderToStaticMarkup(h(...args))
const classes = (html) => html.match(/class="([^"]*)"/)[1].split(" ")

describe("PickSurface", () => {
  test("rests on an opaque ground with a transparent edge, and answers the pointer", () => {
    const rest = classes(draw(PickSurface, null))
    for (const one of ["rounded-choice", "border", "border-transparent", "bg-card"])
      expect(rest).toContain(one)
    expect(rest).toContain("hover:bg-muted")
    expect(draw(PickSurface, { inert: true })).not.toContain("hover:")
  })

  test("chosen takes the blue edge, and the system's selection in forced colours", () => {
    const chosen = classes(draw(PickSurface, { chosen: true }))
    expect(chosen).toContain("border-brand")
    expect(chosen).toContain("forced-colors:border-[Highlight]")
    expect(chosen).not.toContain("border-transparent")
  })

  test("in a group it starts a step above the group's own ground", () => {
    const inside = classes(draw(InGroup, null, h(PickSurface)))
    expect(inside).toContain("bg-muted")
    expect(inside).not.toContain("bg-card")
  })

  test("a chosen card is marked as well as coloured", () => {
    const card = (selected) =>
      draw(
        AppRouterContext.Provider,
        { value: {} },
        h(ChoiceCard, { title: "PostgreSQL", verb: "Use PostgreSQL", selected, onClick: () => {} }),
      )
    expect(card(true)).toContain('data-slot="choice-mark"')
    expect(card(false)).not.toContain('data-slot="choice-mark"')
  })
})

test("a chosen row of a list is a rounded fill, outlined where fills are not painted", () => {
  for (const one of ["rounded-lg", "bg-chosen", "hover:bg-chosen"])
    expect(rowChosen.split(" ")).toContain(one)
  expect(rowChosen).toContain("forced-colors:outline-[Highlight]")
})

test("a tile has three sizes, each with its corner, and no edge", () => {
  for (const [size, shape] of Object.entries(TILE)) {
    const html = draw(Tile, { size })
    for (const one of shape.split(" ")) expect(classes(html)).toContain(one)
    expect(html).not.toContain("border")
  }
  expect(classes(draw(Tile))).toContain("size-10")
})

describe("JoinedBar", () => {
  const bar = (props) =>
    draw(
      JoinedBar,
      { label: "Sync with the remote", ...props },
      h("button", { className: JOINED_PART }, "Fetch"),
      h("button", { className: JOINED_PART }, "Push"),
    )

  test("is one named group with a line between its parts and none inside them", () => {
    const html = bar()
    expect(html).toContain('role="group"')
    expect(html).toContain('aria-label="Sync with the remote"')
    expect(html).toContain("[&amp;&gt;*+*]:border-hairline")
    expect(JOINED_PART.split(" ")).toContain("rounded-none")
  })

  test("its ends take a control's shape without clipping a part's press box", () => {
    expect(classes(bar())).toContain("rounded-full")
    expect(classes(bar({ size: "compact" }))).toContain("rounded-sm")
    expect(bar()).not.toContain("overflow-hidden")
  })
})
