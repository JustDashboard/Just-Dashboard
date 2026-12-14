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

// The directive words ESLint reads off the start of a comment (`eslint-enable` needs no reason:
// it ends a disable, which carries one).
const DISABLE = /^\s*eslint-disable(?:-next-line|-line)?(?:\s|$)/
// ESLint splits a directive's description off at whitespace, two or more dashes, whitespace.
const REASON = /\s-{2,}\s+\S/
// A directive as written: `//` or `/*`, the directive, and the rest of the comment on its line.
const WRITTEN = /(?:\/\/|\/\*)\s*eslint-disable(?:-next-line|-line)?((?:\s[^\n]*?)?)(?:\*\/|$)/gm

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
          if (!DISABLE.test(comment.value) || REASON.test(comment.value)) continue
          context.report({ loc: comment.loc, messageId: "missing" })
        }
      },
    }
  },
}

/**
 * The lines of `text` with an `eslint-disable` comment that gives no reason, read off the text
 * rather than through the linter. A directive that names no rule disables every rule, this one's
 * report on itself included, which no rule can get past, so `src/eslint-directives.test.js` holds
 * every source file to this as well.
 */
export function reasonless(text) {
  const lines = []
  for (const match of text.matchAll(WRITTEN)) {
    if (!REASON.test(match[1])) lines.push(text.slice(0, match.index).split("\n").length)
  }
  return lines
}

const plugin = { rules: { reason } }

export default plugin
