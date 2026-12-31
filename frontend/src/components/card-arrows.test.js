import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

// Cards and rows open through their name and their whole surface. The same
// rule applies to a choice that advances a flow. Check every caller, including
// pages that a browser spec never opens.

const SRC = join(import.meta.dir, "..")
const CARDS = [
  "ChoiceCard",
  "ProductCard",
  "ChoiceRow",
  "Row",
  "OpenCard",
  "StackChoiceRow",
  "ShortcutCard",
]

function sources(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sources(path, out)
    else if (entry.name.endsWith(".tsx")) out.push(path)
  }
  return out
}

/** Each `<Name …>` opening tag in a source, up to the `>` that closes it. */
function openingTags(text, name) {
  const tags = []
  const start = new RegExp(`<${name}\\b`, "g")
  for (const match of text.matchAll(start)) {
    let depth = 0
    let end = match.index + match[0].length
    for (; end < text.length; end++) {
      const char = text[end]
      if (char === "{") depth++
      else if (char === "}") depth--
      else if (char === ">" && depth === 0) break
    }
    tags.push(text.slice(match.index, end + 1))
  }
  return tags
}

test("no card or row is asked for an arrow", () => {
  const asked = []
  for (const path of sources(SRC)) {
    const text = readFileSync(path, "utf8")
    for (const name of CARDS) {
      for (const tag of openingTags(text, name)) {
        // Comments inside a tag say why, and may say "arrow".
        const props = tag.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "")
        if (/\sarrow(\s|=|\/?>)/.test(props)) asked.push(`${relative(SRC, path)}: <${name} arrow…>`)
      }
    }
  }
  expect(asked).toEqual([])
})

test("cards and rows have no arrow option or navigation glyph", () => {
  // Check imports to catch an icon passed through a variable, as the Overview
  // shortcuts did. A grid still needs ArrowRight as a keyboard command.
  for (const file of [
    "components/choice-card.tsx",
    "components/choice-row.tsx",
    "components/row-list.tsx",
    "components/open-card.tsx",
    "components/overview/shortcuts.tsx",
  ]) {
    const text = readFileSync(join(SRC, file), "utf8")
    expect(text, file).not.toMatch(/\barrow\s*\??\s*:\s*boolean\b/)
    expect(text, file).not.toMatch(
      /\bimport\s*\{[^}]*\b(?:ArrowRight|ArrowUpRight|ChevronRight|External)\b/,
    )
  }
})
