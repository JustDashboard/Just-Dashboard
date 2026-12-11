import type { Locator } from "@playwright/test"

/**
 * Each row's height, without the lines between rows. A table draws its
 * borders collapsed, so a row's box holds half the line above it and half its
 * own, and the last row, which has no line of its own, is half a pixel shorter
 * than the rest. Rounding that box left the check to where the table landed:
 * 54 and 53.5 read as one height here and as 54 and 53 in CI. A cell's padding
 * box leaves the borders out, and a row's cells all stretch to it, so a table
 * row is read by its tallest shown cell. Any other row is its rounded box.
 */
export function rowHeights(rows: Locator) {
  return rows.evaluateAll((all) =>
    all.map((row) => {
      if (!(row instanceof HTMLTableRowElement)) {
        return Math.round(row.getBoundingClientRect().height)
      }
      const shown = [...row.cells].filter((cell) => cell.getClientRects().length > 0)
      return Math.max(...shown.map((cell) => cell.clientHeight))
    }),
  )
}
