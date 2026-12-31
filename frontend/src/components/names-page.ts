/*
 * The line that names a page, and the pane that knows it has one.
 *
 * On a phone a page draws its title unless a line of its own already says the name
 * (`PHONE_TITLE` in `page.tsx`). The stylesheet used to look for that line with `:has()` on the
 * pane, and a browser cannot keep such a search small: whatever was added to a page or taken
 * from it, a row or a figure, had the whole page restyled, some 1,500 elements for one. So the
 * line says it to its pane, once when it comes and once when it goes.
 */

const named = new WeakMap<Element, number>()

/** Exported for its test. A ref runs before the page is painted, so no title shows in between. */
export function nameThePane(line: Element | null) {
  const pane = line?.closest("[data-slot=sidebar-inset]")
  if (!pane) return
  const count = (lines: number) => {
    named.set(pane, lines)
    pane.toggleAttribute("data-named", lines > 0)
  }
  count((named.get(pane) ?? 0) + 1)
  return () => count((named.get(pane) ?? 1) - 1)
}

/** What the line that names a page is given: `<div {...NAMES_PAGE}>`. */
export const NAMES_PAGE = { "data-identity": "", ref: nameThePane } as const
