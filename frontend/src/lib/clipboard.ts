import { notify } from "@/lib/toast"

/**
 * The failure, in one sentence.
 *
 * Seventeen files had written their own copy-to-clipboard, and between them they
 * had five different words for the same refusal: "Could not copy", "Could not
 * reach the clipboard", "The browser refused clipboard access", the first with
 * "Select the code and copy it by hand." underneath, and the same pair again
 * with the description in lower case. A failure that reads differently
 * depending on which panel you were in is one the reader cannot learn.
 */
const REFUSED =
  "The browser would not give the page clipboard access. Select the text and copy it by hand."

/** Return null if the target has changed or the request has reported its own error. */
export type CopySource = string | (() => Promise<string | null>)

function canCopy(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function"
}

function canCopyPending(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  )
}

/**
 * Puts text on the clipboard and says what happened.
 *
 * The clipboard needs a user gesture and a secure context. Over plain HTTP on a
 * LAN address — which is how this dashboard is reached before its certificate is
 * set up — `navigator.clipboard` is simply absent, so it is checked rather than
 * assumed: the call sites that omitted the guard threw a TypeError into an
 * unhandled rejection and reported nothing at all.
 *
 * `announce` is what the toast says. Passing nothing means no toast — for the
 * callers that show an inline tick instead (see `useCopy`) and for
 * copy-on-select in the terminal, where a toast on every drag would be
 * unusable.
 */
export async function copyText(
  text: CopySource,
  announce?: string,
  onRefused?: (message: string) => void,
): Promise<boolean> {
  let cancelled = false
  try {
    if (typeof text === "function" && canCopyPending()) {
      await copyPending(async () => {
        const value = await text()
        if (value !== null) return value
        // Reject the promised item so a stale reply cannot clear the clipboard.
        cancelled = true
        throw new Error("Copy cancelled")
      })
    } else {
      if (!canCopy()) throw new Error(REFUSED)
      const value = typeof text === "string" ? text : await text()
      if (value === null) return false
      await navigator.clipboard.writeText(value)
    }
  } catch {
    if (!cancelled) {
      if (onRefused) onRefused(REFUSED)
      else notify.error("Could not copy", undefined, { description: REFUSED })
    }
    return false
  }
  if (announce) notify.success(announce)
  return true
}

/** The same, for the paths where a failure is not worth interrupting anybody. */
export async function copyTextQuietly(text: string): Promise<boolean> {
  try {
    if (!canCopy()) return false
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * Text that is still being made (a request's answer), promised to the
 * clipboard inside the gesture: a write made after the request came back is
 * one Safari refuses. Throws when the browser refuses, for the caller to say
 * what was not copied. Pass a function to avoid starting an audited read
 * when the browser cannot accept a pending write.
 */
export async function copyPending(text: Promise<string> | (() => Promise<string>)): Promise<void> {
  if (!canCopyPending()) throw new Error(REFUSED)
  const pending = typeof text === "function" ? text() : text
  const blob = pending.then((value) => new Blob([value], { type: "text/plain" }))
  // Observe the source even when the browser refuses before consuming the item.
  const write = async () => navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })])
  await Promise.all([blob, write()])
}

/** Whether the page may read the clipboard at all (a secure context that offers it). */
export function canPaste(): boolean {
  return typeof navigator !== "undefined" && navigator.clipboard?.readText !== undefined
}

/** The clipboard's text. Throws when the browser will not let the page read it. */
export async function pasteText(): Promise<string> {
  if (!canPaste()) throw new Error("no clipboard")
  return navigator.clipboard.readText()
}
