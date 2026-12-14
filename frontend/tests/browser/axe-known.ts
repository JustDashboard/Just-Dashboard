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
