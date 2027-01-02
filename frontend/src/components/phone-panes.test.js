import { expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"

/**
 * The foot of a phone belongs to the product's tab bar (`shell/tab-bar.tsx`),
 * and a page's panes are picked under its head (`phone-panes.tsx`). This keeps
 * a page from drawing a bar of its own down there: a strip along the foot that
 * clears the home indicator is one.
 */
const SRC = join(import.meta.dir, "..")
const OWN = "components/phone-panes.tsx"
// A top rule over padding for the home indicator: the foot bar's signature.
const FOOT_BAR = /(?<![\w:-])border-t(?![\w-]).*pb-\[env\(safe-area-inset-bottom\)\]/

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.tsx$/.test(entry.name) ? [path] : []
  })
}

test("no page draws a bar at the foot of a phone by hand", () => {
  const found = []
  for (const path of sources(SRC)) {
    const name = relative(SRC, path)
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((line, at) => {
        if (FOOT_BAR.test(line)) found.push(`${name}:${at + 1}`)
      })
  }
  expect(found).toEqual([])
})

test("the check reads the bar the way it was written twice", () => {
  expect(
    FOOT_BAR.test(
      'className="shrink-0 border-t border-hairline bg-surface-header pb-[env(safe-area-inset-bottom)] lg:hidden"',
    ),
  ).toBe(true)
  // The map's floating button keeps clear of the indicator and is not a bar.
  expect(
    FOOT_BAR.test('"absolute inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] flex"'),
  ).toBe(false)
})

test("the pages that are one pane at a time on a phone are on the shared bar", () => {
  for (const page of [
    "components/git/repo-workspace.tsx",
    "components/assistant/agent/workspace.tsx",
    "components/network/tools-panel.tsx",
    "app/(dashboard)/logs/page.tsx",
  ]) {
    const text = readFileSync(join(SRC, page), "utf8")
    expect(text, page).toContain('from "@/components/phone-panes"')
    expect(text, page).toContain("<PaneBar")
  }
})

test("a pane is hidden only below its break, by a class Tailwind can read", () => {
  // Read from the source: the names must be whole in the file for Tailwind
  // to emit them, which a test of the function's return value would not show.
  const text = readFileSync(join(SRC, OWN), "utf8")
  for (const name of ["max-md:hidden", "max-lg:hidden", "md:hidden", "lg:hidden"]) {
    expect(text).toContain(`"${name}"`)
  }
})

test("the bar is a nav of buttons, with the pane on screen as the current page", async () => {
  const { createElement: h } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { PaneBar } = await import("./phone-panes")
  const html = renderToStaticMarkup(
    h(PaneBar, {
      label: "Logs",
      stops: [
        { key: "sources", label: "Sources", icon: null },
        { key: "log", label: "Log", icon: null, count: 3 },
      ],
      active: "log",
      onPick: () => {},
    }),
  )
  // It promised a tab list's keys and panels and had neither.
  expect(html).not.toContain('role="tab')
  expect(html).not.toContain("aria-selected")
  expect(html).toMatch(/^<nav aria-label="Logs"/)
  const buttons = html.match(/<button[^>]*>/g) ?? []
  expect(buttons).toHaveLength(2)
  expect(buttons[0]).not.toContain("aria-current")
  expect(buttons[1]).toContain('aria-current="page"')
  // A stop is found by its word: what waits there is a picture beside it.
  expect(html).toMatch(/Sources<\/button>/)
  expect(html).toMatch(/Log<span aria-hidden="true"[^>]*>.*3<\/span><\/button>/)
  expect(buttons[1]).toContain('aria-description="3"')
})
