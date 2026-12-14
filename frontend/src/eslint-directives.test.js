// The two rules on eslint-disable comments (#729): each says why after ` -- `
// (eslint-rules/directives.mjs), and one that silences nothing fails the lint
// (linterOptions.reportUnusedDisableDirectives). A rule that refused nothing would
// pass `bun run lint` as happily as one that works, so both are run here on lines
// they refuse and lines they let through, with the options eslint.config.mjs sets.
// A directive that names no rule silences the reason rule on itself, so every
// source file is also read here for a directive without a reason, through the
// same parser and the same test of a comment as the rule.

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

  test("a line comment is no whole-file disable, so it silences nothing and is not refused", () => {
    expect(reported(`// eslint-disable no-debugger\ndebugger`)).toEqual(["no-debugger"])
  })

  test("a reason on a block comment's next line is a reason", () => {
    expect(reported(`/* eslint-disable no-debugger\n   -- a fixture */\ndebugger`)).toEqual([])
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

  test("reads comments, not text that looks like one", () => {
    const code = [
      'const quoted = "// eslint-disable-next-line no-debugger"',
      "const template = `/* eslint-disable */`",
      "/* eslint-disable no-debugger",
      "   -- a reason on the next line */",
      "// eslint-disable no-debugger",
      "/*eslint-disable*/",
    ].join("\n")
    expect(reasonless(code, "example.ts")).toEqual([6])
  })

  test("is the rule's own reading wherever the rule can report", () => {
    const code = [
      "// eslint-disable-next-line no-debugger",
      "debugger",
      "/* eslint-disable no-debugger",
      "   -- a reason on the next line */",
      "debugger // eslint-disable-line no-debugger -- a reason",
      "// eslint-disable no-debugger",
    ].join("\n")
    const byRule = linter
      .verify(code, [{ plugins: { directives }, rules: { "directives/reason": "error" } }], {
        filename: "example.js",
      })
      .filter((m) => m.ruleId === REASON)
      .map((m) => m.line)
    expect(reasonless(code, "example.js")).toEqual(byRule)
    expect(byRule).toEqual([1])
  })

  const ROOT = join(import.meta.dir, "..")
  // What the lint ignores at the frontend's root (eslint.config.mjs's globalIgnores and what is
  // not source), skipped there only: a route folder called `build` deeper down is source.
  const SKIP_AT_ROOT = new Set(["out", "build", "public", "playwright-report", "test-results"])
  const SOURCE = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/

  function sources(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name.startsWith(".") || entry.name === "node_modules") return []
      if (dir === ROOT && SKIP_AT_ROOT.has(entry.name)) return []
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return sources(path)
      return SOURCE.test(entry.name) ? [path] : []
    })
  }

  test("reaches source in a folder whose name the root skips", () => {
    const files = sources(ROOT).map((path) => relative(ROOT, path))
    expect(files).toContain("src/app/(dashboard)/deploy/[id]/(project)/settings/build/page.tsx")
    expect(files).toContain("eslint.config.mjs")
    expect(files.some((file) => file.startsWith("node_modules/"))).toBe(false)
  })

  test("every eslint-disable in the frontend says why", () => {
    const missing = sources(ROOT)
      .map((path) => relative(ROOT, path))
      .flatMap((file) =>
        reasonless(readFileSync(join(ROOT, file), "utf8"), file).map((line) => `${file}:${line}`),
      )
    expect(missing).toEqual([])
  })
})
