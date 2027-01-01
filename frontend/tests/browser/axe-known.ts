/**
 * What axe finds today that the pages' owners fix: by route, by rule, and by
 * the element, named by its tag and its `aria-label` with what a fixture's
 * clock moves taken out (`steady` in axe-gate.spec.ts), with how many of it
 * the route has. Each rule's finding in the UI-system analysis is `FINDING` in
 * the spec.
 *
 * Nothing outside this list may fail, and an element that fails no more, or
 * fails fewer times, fails the gate too, so the list only ever shrinks: a fix
 * lands with its line taken out or its count lowered. It was read from a full
 * run of axe-gate.spec.ts on 26 Nov 2026, when it moved from a rule per route
 * to the elements themselves. It has been empty since 14 Dec 2026 (#728), when
 * the last `label-content-name-mismatch` findings were fixed: a new finding is
 * fixed, not listed.
 */
export const KNOWN: Record<string, Record<string, Record<string, number>>> = {}

/**
 * The routes the gate reads with something standing where their content should: the error screen,
 * the page for an address nothing answers, a part whose read failed, each by its headline
 * (`unread` in unread.ts), or a placeholder no answer ever replaces, by the part it stands in
 * (`waiting`). With why it is left.
 *
 * Axe passes such a page without a word, and what it says of it is not said of the page: twelve
 * routes were the error screen, and 28 more missed some of their answers, until 1 Jan 2027. So a
 * route that ends on one fails the gate unless it is here. The way out is the answer the page asked
 * for, from the fixture its own spec has, not a line in this list. One that is no longer drawn
 * fails the gate too, so this list only shrinks as well.
 */
export const UNREAD: Record<string, { drawn: string[]; why: string }> = {
  missing: {
    drawn: ["Page not found"],
    why: "the page for an address nothing answers is what this route is",
  },
}
