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
 * the page for an address nothing answers, or a part whose read failed, each by its headline
 * (`unread` in unread.ts), with why it is left.
 *
 * Axe passes such a page without a word, and what it says of it is not said of the page: twelve
 * routes were the error screen, none of them known to be, until 31 Dec 2026. So a route that ends
 * on one fails the gate unless it is here. The way out is the answer the page asked for, from the
 * fixture its own spec has, not a line in this list: an error screen has never had a reason to be
 * here. A headline that is no longer drawn fails the gate too, so this list only shrinks as well.
 */
export const UNREAD: Record<string, { drawn: string[]; why: string }> = {
  missing: {
    drawn: ["Page not found"],
    why: "the page for an address nothing answers is what this route is",
  },
  ...Object.fromEntries(
    Object.entries({
      databases__id: [
        "Could not read the busiest statements",
        "Could not read the tables",
        "Could not read what uses it",
      ],
      databases__4: [
        "Could not read the command statistics",
        "Could not read the keyspace",
        "Could not read what uses it",
      ],
      databases__id__access: ["Could not read the accounts"],
      databases__id__access__account: ["Could not read the account"],
      databases__id__backups: ["Could not read the dumps"],
      databases__id__import: ["Something went wrong"],
      databases__id__performance: ["Could not read the sessions"],
      "databases__id__performance--statements": ["Could not read the statements"],
      databases__id__performance__sessions__pid: ["Could not read the sessions"],
      databases__id__performance__statements__key: ["Could not read the statements"],
      databases__id__performance__tables__name: ["Could not read the tables"],
      databases__id__settings__extensions: ["Could not read the extensions"],
      databases__id__settings__parameters: ["Could not read the parameters"],
      databases__id__settings__pooling: ["Could not read the pooler"],
      databases__id__settings__version: ["Could not read upgrade options"],
    }).map(([route, drawn]) => [
      route,
      {
        drawn,
        why: "database-fixture.ts answers this read with an empty list; the answer is still private to the page's own database-*.spec.ts",
      },
    ]),
  ),
  ...Object.fromEntries(
    Object.entries({
      proxy: ["Could not read the audit log"],
      proxy__alerts: ["Not mocked"],
      proxy__certificates__name: ["Not mocked"],
      proxy__sites: ["Not mocked"],
      proxy__traffic: ["Not mocked"],
      "proxy__traffic--errors": ["Not mocked", "Not mocked"],
    }).map(([route, drawn]) => [
      route,
      {
        drawn,
        why: "proxy-fixtures.ts leaves this read out; the answer is still private to the page's own proxy-*.spec.ts",
      },
    ]),
  ),
}
