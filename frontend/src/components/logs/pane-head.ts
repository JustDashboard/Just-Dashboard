import { cn } from "@/lib/utils"

/**
 * A log pane's bands and lines all start 12px in, or as far in as the page
 * that holds the pane says its own content does (`--tool-inset`).
 *
 * Where a log pane's first line starts. Its name stands on the 12px every
 * band under it (the search field, the chips, the count) starts on, so the
 * pane has one left edge. A source picker is a button with 8px of its own
 * before its words (`PICKER_PAD`), so its box starts that much sooner.
 */
export function paneHeadInset(picker: boolean) {
  return cn(
    STRIP_END,
    picker ? "pl-[calc(var(--tool-inset,0.75rem)-0.5rem)]" : "pl-[var(--tool-inset,0.75rem)]",
  )
}

/** The strip ends in an icon with 8px of its own around the glyph, so the glyph ends where the search field does. */
export const STRIP_END = "pr-[calc(var(--tool-inset,0.75rem)-0.5rem)]"

/** The picker's own padding. A `Button` with an icon in it sets one of its own, so this names the same case. */
export const PICKER_PAD = "has-[>svg]:px-2"

/**
 * The views' strip on a line of its own, as a narrow pane has it. The strip
 * paints its track 2px inside its box, so the box starts 2px before the edge
 * the pane's other lines have, and is that much wider than its line: Export
 * at its end keeps the edge the field under it ends on.
 */
export function stripInset(picker: boolean) {
  return picker
    ? "@max-lg/logs:ml-1.5"
    : "@max-lg/logs:-ml-0.5 @max-lg/logs:w-[calc(100%+0.125rem)] @max-lg/logs:max-w-none"
}
