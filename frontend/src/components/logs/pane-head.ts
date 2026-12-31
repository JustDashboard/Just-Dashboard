/**
 * Where a log pane's first line starts. Its name stands on the 12px every
 * band under it (the search field, the chips, the count) starts on, so the
 * pane has one left edge. A source picker is a button with 8px of its own
 * before its words (`PICKER_PAD`), so its box starts that much sooner.
 */
export function paneHeadInset(picker: boolean) {
  return picker ? "pr-1 pl-1" : "pr-1 pl-3"
}

/** The picker's own padding. A `Button` with an icon in it sets one of its own, so this names the same case. */
export const PICKER_PAD = "has-[>svg]:px-2"

/**
 * The views' strip on a line of its own, as a narrow pane has it. The strip
 * paints its track 2px inside its box, so the box starts at 10px for the
 * track to stand on the pane's 12px.
 */
export function stripInset(picker: boolean) {
  return picker ? "@max-lg/logs:ml-1.5" : "@max-lg/logs:-ml-0.5"
}
