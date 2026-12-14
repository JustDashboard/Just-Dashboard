import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

// No card and no row draws an arrow at its end (the standard's *No arrow on a
// card*): the operator took it off page by page from 24 Nov 2026 and made it
// the default on 14 Dec 2026 (#723), "it's self explanatory that you can click
// it". The components keep an `arrow` prop that is off unless asked; this
// reads the source, since no browser spec opens every page, and names a
// caller that asks for one again, or a default that drifts back to drawing it.

const SRC = join(import.meta.dir, "..")
const CARDS = ["ChoiceRow", "Row", "OpenCard", "StackChoiceRow"]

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

test("the arrow is off unless a caller asks for it", () => {
  for (const file of [
    "components/choice-row.tsx",
    "components/row-list.tsx",
    "components/open-card.tsx",
  ]) {
    const text = readFileSync(join(SRC, file), "utf8")
    expect(text, file).toContain("arrow = false,")
    expect(text, file).not.toContain("arrow = true")
  }
})
