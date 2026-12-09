/**
 * A compose command run from the Stacks list, in words: what it is called in
 * a sentence that says it could not be done, and why it was not, from the
 * answer the server gave.
 */

/**
 * Each compose verb the list runs, as it reads after "Could not". The route's
 * own name read "Could not down shop" and "Could not up shop".
 */
const VERB_WORDS: Record<string, string> = {
  up: "deploy",
  restart: "restart",
  stop: "stop",
  update: "pull and redeploy",
  down: "stop and remove",
}

/** "deploy", "pull and redeploy": a compose verb as it reads in a sentence. */
export function stackVerbWords(action: string): string {
  return VERB_WORDS[action] ?? action
}

/** How much of compose's last line a toast carries. */
const LINE_MAX = 200

/**
 * Why a compose command failed, as a toast says it under its title.
 *
 * A command compose ran and that exited badly is answered 502 with compose's
 * result (`{ exitCode, output }`) rather than an error, and the reason the
 * API client made of that body was the body: the toast read
 * `{"action":"stop","stack":"shop","exitCode":1,…`. Compose's last line is
 * the one that says what went wrong ("Error response from daemon: …"), so
 * that is what it says, after the status it exited with.
 *
 * Anything else (a refusal, a stack that has gone, the network) is left as
 * it came, for `failureReason` to word.
 */
export function composeFailure(error: unknown): unknown {
  const body = (error as { body?: unknown } | null)?.body as
    { exitCode?: unknown; output?: unknown; error?: unknown } | undefined
  if (!body || typeof body !== "object" || body.error !== undefined) return error
  if (typeof body.exitCode !== "number") return error
  const output = typeof body.output === "string" ? body.output : ""
  const last = output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1)
  const line = last && last.length > LINE_MAX ? `${last.slice(0, LINE_MAX - 1)}…` : last
  return new Error(
    line
      ? `compose exited with status ${body.exitCode}: ${line}`
      : `compose exited with status ${body.exitCode}`,
  )
}
