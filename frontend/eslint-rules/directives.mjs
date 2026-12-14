/**
 * An `eslint-disable` comment that does not say why, as an ESLint plugin (#729).
 *
 * A disable is a finding someone decided the rule has wrong at that spot, and the next reader
 * cannot tell that decision from a shortcut unless it is written down. ESLint reads what follows
 * ` -- ` on a directive as its description, so the reason goes there, on the directive itself,
 * where it moves and is deleted with it. `eslint-comments/require-description` does the same, but
 * it is one rule out of a plugin of others this codebase does not want.
 *
 * `linterOptions.reportUnusedDisableDirectives` in `eslint.config.mjs` is the other half: a
 * disable that silences nothing fails the lint, so a reason never outlives the finding it was for.
 */

import { parse } from "@typescript-eslint/parser"

// The disable directives as ESLint reads them off the start of a comment. A line comment carries
// only the -line and -next-line forms: ESLint does not read `// eslint-disable` as a directive, so
// it silences nothing and the lint already reports what it meant to hide. `eslint-enable` needs
// no reason: it ends a disable, which carries one.
const BLOCK = /^\s*eslint-disable(?:-next-line|-line)?(?:\s|$)/
const LINE = /^\s*eslint-disable(?:-next-line|-line)(?:\s|$)/
// ESLint splits a directive's description off at whitespace, two or more dashes, whitespace.
const REASON = /\s-{2,}\s+\S/
// The start of what could be a disable directive, read off a file's text. Each is held to the
// rest of its line up to the first `*/`, so this finds more directives without a reason than
// there are (one quoted in a string, a `// eslint-disable`, a reason on a block comment's next
// line) and never fewer: it picks out the few files worth parsing, and parsing settles the rest.
const WRITTEN = /(?:\/\/|\/\*)\s*eslint-disable/g

function suspect(text) {
  for (const match of text.matchAll(WRITTEN)) {
    const rest = text
      .slice(match.index + match[0].length)
      .split("\n", 1)[0]
      .split("*/", 1)[0]
    if (!REASON.test(rest)) return true
  }
  return false
}

/** Whether `comment` (an ESTree comment: `type` and `value`) is a disable with no reason. */
export function missesReason(comment) {
  const directive = comment.type === "Line" ? LINE : BLOCK
  return directive.test(comment.value) && !REASON.test(comment.value)
}

const reason = {
  meta: {
    type: "suggestion",
    docs: { description: "An eslint-disable comment gives its reason after ` -- `." },
    schema: [],
    messages: {
      missing:
        "[disable-reason] Say why the rule is wrong here after ` -- ` on the directive (`eslint-disable-next-line rule -- reason`), or fix what it found (docs/internal/frontend/README.md).",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (missesReason(comment)) context.report({ loc: comment.loc, messageId: "missing" })
        }
      },
    }
  },
}

/**
 * The lines of `text` (the file `filename`) with an `eslint-disable` comment that gives no reason,
 * read through the parser rather than the linter. A directive that names no rule disables every
 * rule, this one's report on itself included, which no rule can get past, so
 * `src/eslint-directives.test.js` holds every source file to this as well. Only a file whose text
 * could hold one is parsed (every directive in the tree has its reason, so normally none is),
 * which keeps a read of the whole tree well under a second.
 */
export function reasonless(text, filename = "file.tsx") {
  if (!suspect(text)) return []
  const { comments } = parse(text, { comment: true, jsx: !/\.[cm]?ts$/.test(filename), loc: true })
  return comments.filter(missesReason).map((comment) => comment.loc.start.line)
}

const plugin = { rules: { reason } }

export default plugin
