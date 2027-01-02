import { describe, expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { CHOICE_ROW_BOX, ChoiceListSkeleton } from "./choice-row"

describe("ChoiceListSkeleton", () => {
  const cards = (html) => html.match(/<li[^>]*>[\s\S]*?<\/li>/g) ?? []

  test("each ghost card is ChoiceRow's 58px box: its 1px border around the row's 56px", () => {
    // The row's box is min-h-14 (56px) inside a border on a card of its own.
    expect(CHOICE_ROW_BOX.split(" ")).toContain("min-h-14")
    expect(CHOICE_ROW_BOX.split(" ")).toContain("py-2.5")
    // A phone's two lines are 38px: with 10px above and below they would grow the row.
    expect(CHOICE_ROW_BOX.split(" ")).toContain("phone-screen:py-2")
    const html = renderToStaticMarkup(h(ChoiceListSkeleton, { rows: 3 }))
    expect(cards(html)).toHaveLength(3)
    for (const card of cards(html)) {
      const [, edge] = card.match(/data-slot="pick-surface"[^>]* class="([^"]*)"/)
      expect(edge.split(" ")).toContain("border")
      expect(edge.split(" ")).toContain("rounded-choice")
      expect(edge.split(" ")).not.toContain("min-h-14")
      expect(card).toContain(`class="${CHOICE_ROW_BOX} items-center gap-3"`)
    }
  })

  test("keeps the skeleton slot specs wait on, and stays out of the accessibility tree", () => {
    const html = renderToStaticMarkup(h(ChoiceListSkeleton, { rows: 2, lines: 2 }))
    expect(html).toStartWith('<ul aria-hidden="true"')
    expect(html).toContain('data-slot="skeleton"')
  })

  test("the mark slot takes the size the row's leading mark does", () => {
    expect(renderToStaticMarkup(h(ChoiceListSkeleton, { rows: 1 }))).toContain("size-8")
    expect(renderToStaticMarkup(h(ChoiceListSkeleton, { rows: 1, mark: "md" }))).toContain(
      "size-10",
    )
    expect(renderToStaticMarkup(h(ChoiceListSkeleton, { rows: 1, mark: false }))).not.toContain(
      "size-8",
    )
  })

  test("no rows draws nothing: the empty slab is the caller's", () => {
    expect(renderToStaticMarkup(h(ChoiceListSkeleton, { rows: 0 }))).toBe("")
  })
})
