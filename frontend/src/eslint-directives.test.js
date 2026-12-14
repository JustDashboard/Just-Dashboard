// The two rules on eslint-disable comments (#729): each says why after ` -- `
// (eslint-rules/directives.mjs), and one that silences nothing fails the lint
// (linterOptions.reportUnusedDisableDirectives). A rule that refused nothing would
// pass `bun run lint` as happily as one that works, so both are run here on lines
// they refuse and lines they let through, with the options eslint.config.mjs sets.
// A directive that names no rule silences the reason rule on itself, so every
// source file is also read here for a directive without a reason.

import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { Linter } from "eslint"
import tsParser from "@typescript-eslint/parser"
import directives, { reasonless } from "../eslint-rules/directives.mjs"

const linter = new Linter({ configType: "flat" })

/** What the lint says about `code`: the rule's id, or "unused" for an unused directive. */
function reported(code) {
  const messages = linter.verify(
    code,
    [
      {
        files: ["**/*.tsx"],
        languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
        linterOptions: { reportUnusedDisableDirectives: "error" },
        plugins: { directives },
        rules: { "directives/reason": "error", "no-debugger": "error" },
      },
    ],
    { filename: "src/components/example.tsx" },
  )
  for (const m of messages) if (m.fatal) throw new Error(m.message)
  return messages.map((m) => (m.ruleId === null ? "unused" : m.ruleId))
}

const REASON = "directives/reason"

describe("an eslint-disable says why", () => {
  test("a directive with no reason is refused, in each of its forms", () => {
    expect(reported(`// eslint-disable-next-line no-debugger\ndebugger`)).toEqual([REASON])
    expect(reported(`debugger // eslint-disable-line no-debugger`)).toEqual([REASON])
    expect(reported(`/* eslint-disable no-debugger */\ndebugger`)).toEqual([REASON])
    expect(
      reported(
        `export const X = () => (\n  <div>\n    {/* eslint-disable-next-line no-debugger */}\n  </div>\n)`,
      ),
    ).toContain(REASON)
  })

  test("a directive that names no rule silences the rule on itself, which the source read catches", () => {
    expect(reported(`/* eslint-disable */\ndebugger`)).toEqual([])
    expect(reported(`debugger // eslint-disable-line`)).toEqual([])
    expect(reasonless(`/* eslint-disable */\ndebugger`)).toEqual([1])
    expect(reasonless(`debugger\ndebugger // eslint-disable-line`)).toEqual([2])
    expect(reasonless(`/* eslint-disable -- a generated file */\ndebugger`)).toEqual([])
  })

  test("dashes with nothing after them are no reason", () => {
    expect(reported(`// eslint-disable-next-line no-debugger --\ndebugger`)).toContain(REASON)
    expect(reported(`// eslint-disable-next-line no-debugger -- \ndebugger`)).toEqual([REASON])
    expect(reasonless(`// eslint-disable-next-line no-debugger --\ndebugger`)).toEqual([1])
  })

  test("a reason after ` -- ` lets it through, and eslint-enable needs none", () => {
    expect(
      reported(`// eslint-disable-next-line no-debugger -- the test's own pause\ndebugger`),
    ).toEqual([])
    expect(
      reported(
        `/* eslint-disable no-debugger -- a fixture */\ndebugger\n/* eslint-enable no-debugger */`,
      ),
    ).toEqual([])
  })

  test("a comment that only mentions a directive is not one", () => {
    expect(
      reported(`// A reason goes after eslint-disable-next-line's rule.\nexport const x = 1`),
    ).toEqual([])
  })
})

describe("a disable that silences nothing", () => {
  test("fails the lint, reason or not", () => {
    expect(
      reported(`// eslint-disable-next-line no-debugger -- once paused here\nexport const x = 1`),
    ).toEqual(["unused"])
  })
})

describe("the source read", () => {
  test("finds each form, as the rule does, and passes a reason", () => {
    const code = [
      "// eslint-disable-next-line no-debugger",
      "x // eslint-disable-line no-debugger",
      "{/* eslint-disable-next-line @next/next/no-img-element */}",
      "/* eslint-disable no-debugger */",
      "// eslint-disable-next-line no-debugger -- a reason",
      "{/* eslint-disable-next-line a, b -- a reason */}",
      "// eslint-enable no-debugger",
      "// A reason goes after eslint-disable-next-line's rule.",
    ].join("\n")
    expect(reasonless(code)).toEqual([1, 2, 3, 4])
  })

  // This file's fixtures are the one place a directive is written without a reason on purpose.
  const HERE = "src/eslint-directives.test.js"
  const ROOT = join(import.meta.dir, "..")
  const SKIP = new Set([
    "node_modules",
    ".next",
    "out",
    "build",
    "public",
    "playwright-report",
    "test-results",
  ])
  const SOURCE = /\.(?:[cm]?js|jsx|ts|tsx)$/

  function sources(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name.startsWith(".") || SKIP.has(entry.name)) return []
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return sources(path)
      return SOURCE.test(entry.name) ? [path] : []
    })
  }

  test("every eslint-disable in the frontend says why", () => {
    const missing = sources(ROOT)
      .map((path) => relative(ROOT, path))
      .filter((file) => file !== HERE)
      .flatMap((file) =>
        reasonless(readFileSync(join(ROOT, file), "utf8")).map((line) => `${file}:${line}`),
      )
    expect(missing).toEqual([])
  })
})
