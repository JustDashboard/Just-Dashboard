"use client"

import { useColumnWidth } from "./use-column-width"

/**
 * Render one set of rows. Even at a desktop viewport the fixed columns can
 * take the whole pane when the reader enlarges the text. Measure in the same
 * units as those columns, including after a change to the page's font size.
 */
export function useComparisonTable(minRem: number) {
  const [measure, width] = useColumnWidth<HTMLElement>("rem")
  return [measure, width >= minRem] as const
}
