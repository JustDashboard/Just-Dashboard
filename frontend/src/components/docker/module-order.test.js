import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/*
  Which of two pages loads a module first is the bundle's business, so a
  module that uses another's value while it loads must not be reachable from
  it: the Stacks pages loaded `stack-readings` before `containers`, which read
  a constant of it through `overview`, and every one of them stopped at
  "Cannot access … before initialization" while the type checker, and every
  unit test run after one that had loaded `containers` first, were content.
  The section's pure modules therefore import each other one way.
*/
const DIR = import.meta.dir

function importsOf(name) {
  const text = readFileSync(join(DIR, `${name}.ts`), "utf8")
  const found = new Set()
  // A type is gone at run time, whether the line or only its names say so.
  for (const [, clause, from] of text.matchAll(
    /^(?:import|export)\s+(?!type\b)([^"']*?)\s*from\s+"@\/components\/docker\/([\w-]+)"/gm,
  )) {
    const names = clause.replace(/[{}]/g, "").split(",")
    if (names.some((each) => each.trim() && !each.trim().startsWith("type "))) found.add(from)
  }
  return found
}

const modules = readdirSync(DIR)
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
  .map((file) => file.slice(0, -3))
const graph = new Map(modules.map((name) => [name, importsOf(name)]))

test("the docker section's modules import each other one way", () => {
  // The check is worth something only while it sees the imports there are.
  expect([...graph.get("stack-readings")]).toContain("containers")
  const loops = []
  for (const start of modules) {
    const walk = (name, path) => {
      for (const next of graph.get(name) ?? []) {
        if (next === start) loops.push([...path, next].join(" → "))
        else if (!path.includes(next)) walk(next, [...path, next])
      }
    }
    walk(start, [start])
  }
  expect(loops).toEqual([])
})
