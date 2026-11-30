import { describe, expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import { MoveBar } from "./move-bar"

// The bar's contract, read from its markup: one component for both verbs, and
// a press that would change nothing held where the keyboard can still reach it.

const draw = (props) => renderToStaticMarkup(h(TooltipProvider, null, h(MoveBar, props)))

const buttons = (html) =>
  [...html.matchAll(/<button([^>]*)>/g)].map(([, attrs]) => ({
    name: attrs.match(/aria-label="([^"]*)"/)?.[1],
    held: /aria-disabled="true"/.test(attrs),
    disabled: /\sdisabled=""/.test(attrs),
    why: attrs.match(/aria-description="([^"]*)"/)?.[1],
  }))

describe("MoveBar", () => {
  test("Move and Size are one component, told apart by their verb", () => {
    const move = draw({ name: "api", onMove: () => {} })
    const size = draw({ name: "api", onMove: () => {}, verb: "Size" })
    expect(move).toContain('data-slot="move-bar"')
    expect(move).toContain('data-verb="move"')
    expect(size).toContain('data-slot="move-bar"')
    expect(size).toContain('data-verb="size"')
    expect(buttons(size).map((b) => b.name)).toEqual([
      "Make api narrower",
      "Make api shorter",
      "Make api taller",
      "Make api wider",
    ])
  })

  test("a way that would change nothing is held, still focusable, and says why", () => {
    const html = draw({
      name: "monitoring",
      onMove: () => {},
      verb: "Size",
      // As small as what is in it: it can only grow.
      can: (direction) => direction.x > 0 || direction.y > 0,
    })
    expect(buttons(html)).toEqual([
      {
        name: "Make monitoring narrower",
        held: true,
        disabled: false,
        why: "It cannot get any narrower",
      },
      {
        name: "Make monitoring shorter",
        held: true,
        disabled: false,
        why: "It cannot get any shorter",
      },
      { name: "Make monitoring taller", held: false, disabled: false, why: undefined },
      { name: "Make monitoring wider", held: false, disabled: false, why: undefined },
    ])
  })

  test("without `can` every way is open", () => {
    const html = draw({ name: "api", onMove: () => {} })
    expect(buttons(html).every((b) => !b.held && !b.disabled)).toBe(true)
  })
})
