import { answers, ANSWERS_CHANNEL } from "@/lib/answers"
import { adoptEarlyReads, readResponse } from "@/lib/api"
import { isTransient, waitAfterFailure } from "@/lib/backoff"
import { EARLY_READS, EARLY_READS_CONTROL, earlyReads } from "@/lib/early-reads"
import type { AuthStatus } from "@/lib/types"

/**
 * The first question every page load asks: who is signed in. Only the server saying "nobody" is
 * that answer.
 *
 * The probe used to take any failure for it. A 429 from a limiter bucket that a restored window
 * of tabs had just drained, a 502 while the backend restarted itself, a network that had not come
 * back after a lid opened: each sent a signed-in person to the sign-in form, where the form stayed
 * although the session was still good, and the page they had asked for was gone. So a failure that
 * is not the server's "nobody" is waited out and asked again, by the rules every poll waits by
 * (`lib/backoff.ts`): what `Retry-After` asked for, or a wait that doubles to a ceiling.
 */

type ProbeOptions = {
  /** An error that is the server's considered "nobody is signed in": stop, and throw it. */
  signedOut: (err: unknown) => boolean
  /** False once nobody is waiting for the answer: a newer sign-in, or the page gone. */
  live: () => boolean
  /** Told each failure that is being waited out, so the splash can say why it is still there. */
  onWait?: (err: unknown) => void
  pause?: (ms: number) => Promise<void>
  random?: () => number
}

/** The first retry comes after one to two seconds; the rest double from there. */
const PROBE_BASE_MS = 1000

/**
 * Asks until something answers. Resolves with the answer, rejects with the error `signedOut`
 * accepted, and resolves with nothing once `live` says nobody is waiting.
 */
export async function untilAnswered<T>(
  ask: (attempt: number) => Promise<T>,
  {
    signedOut,
    live,
    onWait,
    pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
  }: ProbeOptions,
): Promise<T | undefined> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask(attempt)
    } catch (err) {
      if (!live()) return undefined
      if (signedOut(err)) throw err
      onWait?.(err)
      await pause(waitAfterFailure(err, attempt, PROBE_BASE_MS, random()))
      if (!live()) return undefined
    }
  }
}

type Refusal = { status?: unknown; message?: unknown }

/**
 * What the splash says while the probe waits: that the page is still coming, and why it is not
 * here yet. A refusal the server meant (the network allowlist's 403) is said in its own words.
 */
export function waitingReason(err: unknown): string {
  const refusal = (err ?? {}) as Refusal
  if (refusal.status === 429)
    return "The server is answering too many requests at once. Trying again shortly."
  if (isTransient(err)) return "The server is not answering. Trying again."
  const words = typeof refusal.message === "string" ? refusal.message.trim() : ""
  if (!words) return "The server refused the request. Trying again."
  const capital = words.charAt(0).toUpperCase() + words.slice(1)
  return `${/[.!?]$/.test(capital) ? capital : `${capital}.`} Trying again.`
}

/** Where the document's own script leaves the request it started, on `window`. */
const EARLY_SESSION = "__jdSession"
const WATCH = "__jdSessionWatch"

/**
 * The probe, started by the document itself rather than by the app.
 *
 * Every dashboard route is a splash until the session is known, and the question used to be
 * asked only after about 450 KB of JavaScript had been downloaded, parsed and hydrated: three
 * steps in a row, each a round trip or more over a tunnel. This is one line for a nonced inline
 * script in the root layout's `<head>`: it sends the same request the provider would have sent
 * and leaves the promise on `window`, so the answer travels while the JavaScript does and is
 * usually there by the time `earlySession` asks for it.
 *
 * Not a `<link rel=preload as=fetch>`: whether a preloaded response is handed to a later
 * `fetch` depends on the browser and on the response's cache headers, and a miss is a second
 * request against the limiter. A promise is taken or it is not.
 */
export function sessionProbeScript(apiBase: string): string {
  // `<` cannot appear in an inline script without risking the end of it.
  const url = JSON.stringify(`${apiBase}/auth/session`).replace(/</g, "\\u003c")
  // The no-op catch keeps a failed request from being reported as unhandled before the
  // provider has mounted to handle it; the promise the provider takes still rejects.
  return (
    // Cover the time before answers.ts opens its channel. A new cookie makes even a successful
    // session response obsolete. An ordinary write invalidates just the page's early reads.
    `try{if(window.BroadcastChannel){` +
    `(window.${WATCH}=new window.BroadcastChannel(${JSON.stringify(ANSWERS_CHANNEL)}))` +
    `.onmessage=function(e){if(e.data.forgotten)window.${EARLY_SESSION}=undefined;` +
    `window.${EARLY_READS}=undefined;var c=window.${EARLY_READS_CONTROL};if(c)c.abort()}` +
    `}}catch(e){};` +
    `try{(window.${EARLY_SESSION}=fetch(${url},{credentials:"include"}))` +
    `.catch(function(){})}catch(e){}`
  )
}

/**
 * The answer to the request the document started, once: the first probe of a page load takes it
 * and every later ask (a retry, a recheck) makes its own. Nothing when the document started none.
 */
export function earlySession(live: () => boolean = () => true): Promise<AuthStatus> | undefined {
  if (typeof window === "undefined") return undefined
  const holder = window as Window & {
    [EARLY_SESSION]?: Promise<Response>
    [WATCH]?: BroadcastChannel
    [EARLY_READS_CONTROL]?: AbortController
  }
  holder[WATCH]?.close()
  holder[WATCH] = undefined
  const reads = earlyReads()
  const controller = holder[EARLY_READS_CONTROL]
  holder[EARLY_READS_CONTROL] = undefined
  const started = holder[EARLY_SESSION]
  if (!started) {
    controller?.abort()
    return undefined
  }
  holder[EARLY_SESSION] = undefined
  // Take both together, but put nothing in the shared store until this very probe succeeds.
  // A retry might be made under a different account, even on the first load of the document.
  const mark = answers.mark()
  if (controller)
    answers.session().addEventListener("abort", () => controller.abort(), { once: true })
  let adopted = false
  return started
    .then(async (res) => {
      const status = await readResponse<AuthStatus>(res, "/auth/session")
      if (live() && !controller?.signal.aborted && mark === answers.mark() && mayAdopt(status)) {
        adoptEarlyReads(reads)
        adopted = true
      }
      return status
    })
    .finally(() => {
      if (!adopted) controller?.abort()
    })
}

/** A partial session or an answer without a usable identity cannot own page reads. */
function mayAdopt(status: AuthStatus): boolean {
  const user = status?.user
  return (
    status?.authenticated === true &&
    !status.needsTotp &&
    !status.needsEnrollment &&
    !status.needsPasswordChange &&
    !!user &&
    !user.disabled &&
    Number.isSafeInteger(user.id) &&
    user.id > 0 &&
    typeof user.role === "string" &&
    user.role.length > 0 &&
    Array.isArray(status.capabilities) &&
    status.capabilities.includes("read") &&
    status.capabilities.every((capability) => typeof capability === "string")
  )
}
