import { answers } from "@/lib/answers"
import { get } from "@/lib/api"
import { DEAR, READS } from "@/lib/read-ahead-pages"
import { allowanceLeft, readerSignal } from "@/lib/shared-reads"
import type { Capability } from "@/lib/types"

/**
 * A page's readings, asked for while its link is being pressed.
 *
 * Between the hand settling on a link and the page behind it asking for its data there is time
 * for the answer to have come: a rest on the link, the press, the page's own code. `readAhead` is
 * called at the first of those (`lib/routing/link-intent.ts`) with the link's address and asks
 * for what that page will ask for first. The page's own poll then joins the request that is on
 * its way, or takes the answer that has just landed (`lib/shared-reads.ts`): nothing is asked
 * twice, and a page nobody opened after all cost its few reads.
 *
 * Only what `read-ahead-pages.ts` lists: reads of the most used pages, none that is audited or
 * asks somebody else's server, and of those none that costs the host work (`DEAR`).
 */

/** Reads set off for pages nobody has opened yet, at most, in `WINDOW_MS`. */
export const AT_MOST = 24
const WINDOW_MS = 10_000

/** The account's allowance left, under which nothing is asked that nobody asked for. */
const SPARE = 60

type Can = (capability: Capability) => boolean

/** The page's reads, omitting work reserved for an actual visit when only its link was touched. */
export function readsOf(href: string, can: Can, forWhat: "page" | "link" = "page"): string[] {
  const path = href.split(/[?#]/, 1)[0].replace(/(.)\/$/, "$1")
  const parts = path.split("/")
  for (const [page, reads] of READS) {
    const wanted = page.split("/")
    if (wanted.length !== parts.length) continue
    const names: Record<string, string> = {}
    const fits = wanted.every((part, i) => {
      if (!part.startsWith(":")) return part === parts[i]
      names[part] = parts[i]
      // `:id` is a number: `/deploy/templates` is a page of its own, not a project.
      return part === ":id" ? /^\d+$/.test(parts[i]) : parts[i] !== ""
    })
    if (!fits) continue
    // Staging needs the environment list before it can name its own reads.
    const staging =
      page.startsWith("/deploy/:id") &&
      new URL(href, "https://dashboard.invalid").searchParams.get("env") === "staging"
    return reads.flatMap((read) => {
      const [address, needs] = typeof read === "string" ? [read] : read
      if (staging && !address.endsWith("/environments")) return []
      // Check the template before replacing :id. A database summary dials that database.
      if ((forWhat === "link" && DEAR.has(address)) || (needs && !can(needs))) return []
      return address.replace(/:[a-z]+/g, (name) => names[name] ?? name)
    })
  }
  return []
}

export function createReadAhead({
  ask = (address: string) => {
    const signal = AbortSignal.any([answers.session()])
    readerSignal(signal, { size: 0 })
    // Whoever opens the page asks again and says what went wrong; here nobody is waiting.
    get(address, undefined, signal).catch(() => {})
  },
  now = Date.now,
  allowance = allowanceLeft,
} = {}) {
  let asked: number[] = []
  return (href: string, can: Can) => {
    if (allowance() < SPARE) return
    asked = asked.filter((at) => now() - at < WINDOW_MS)
    for (const address of readsOf(href, can, "link")) {
      if (asked.length >= AT_MOST) return
      if (answers.fresh(address)) continue
      asked.push(now())
      ask(address)
    }
  }
}

export const readAhead = createReadAhead()
