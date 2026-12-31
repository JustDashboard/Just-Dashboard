/**
 * Where a log pane's first line starts. Its name stands on the 12px every
 * band under it (the search field, the chips, the count) starts on, so the
 * pane has one left edge. A source picker is a button with 6px of its own
 * before its words (more under a finger), so its box starts that much sooner.
 */
export function paneHeadInset(picker: boolean) {
  return picker ? "pr-1 pl-1.5 max-sm:pl-1" : "pr-1 pl-3"
}
