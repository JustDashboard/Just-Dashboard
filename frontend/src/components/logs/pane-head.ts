/**
 * A log pane's bands and lines all start 12px in, or as far in as the page
 * that holds the pane says its own content does (`--tool-inset`).
 *
 * Where a log pane's first line starts. Its name stands on the 12px every
 * band under it (the search field, the chips, the count) starts on, so the
 * pane has one left edge. A source picker is a button with 6px of its own
 * before its words (more under a finger), so its box starts that much sooner.
 */
export function paneHeadInset(picker: boolean) {
  return picker
    ? "pr-1 pl-[calc(var(--tool-inset,0.75rem)-0.375rem)] max-sm:pl-[calc(var(--tool-inset,0.875rem)-0.625rem)]"
    : "pr-1 pl-[var(--tool-inset,0.75rem)]"
}
