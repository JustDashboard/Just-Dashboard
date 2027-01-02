/**
 * What this tab's reads last answered, by address, so a page opened again is drawn at once with
 * what it said the last time while the new answer is on its way.
 *
 * Every page of the app is unmounted when it is left, and every poll used to start again from
 * nothing: a skeleton on each return, seconds after the same rows had been on screen. The answers
 * are kept here, below the hooks, so no page has to ask for it. `usePoll` recalls what its
 * fetcher would have said (`lib/recall.ts`) and draws that, with `loading` still true, until the
 * answer it asked for lands.
 *
 * **In memory and nowhere else.** An answer can hold anything the person may read: a container's
 * environment, a database's rows. It is never written to Web Storage or IndexedDB, and it goes
 * with the page's JavaScript.
 *
 * **What makes an answer unfit to draw again:**
 *
 *  - it is older than `KEEP_MS`;
 *  - this tab changed something since the read set off (`changed`), so it may be the picture from
 *    before what the person just did. A change drops everything it can have reached, which is
 *    everything unless its section is one of the few whose changes stay inside (`CONTAINED`);
 *  - the server refused the address since (`refused`): what a permission no longer allows is not
 *    drawn from memory;
 *  - it is a plan, a preview or a pending confirmation (`mayKeep`): those are read to decide
 *    something and are only ever worth their newest answer;
 *  - the account changed, signed out or lost its session (`forget`);
 *  - another tab of this browser did any of that, which it says over a `BroadcastChannel`.
 *
 * The oldest used go first when the budget is full, and one answer too large for a fair share of
 * it is not kept at all.
 */

import { writes } from "@/lib/in-turn"

/** An answer this young is current: a page that has just opened need not ask for it again. */
export const FRESH_MS = 2000

/**
 * So is one this young that the document itself asked for (`lib/early-reads.ts`) and no page has
 * drawn yet: it was asked for the page that is opening, however long its code took to start. From
 * the moment it is drawn it is current for as long as any other.
 */
export const EARLY_MS = 10_000

/** How long an answer is kept for whoever opens the page again. */
export const KEEP_MS = 30 * 60_000

/**
 * How often what has outlived that is looked for. An answer nobody asks for again is never looked
 * up either, and would otherwise stay for as long as the tab does, on screen or not.
 */
export const SWEEP_MS = 5 * 60_000

/** What the kept answers may add up to, in characters of JSON, and the most one may take of it. */
export const BUDGET = 12_000_000
export const LARGEST = 2_000_000

export type Kept = {
  /** When it was answered, in epoch milliseconds: the age a page says it has. */
  at: number
  /** An answer as it arrived. Read again by each reader, so none can change another's. */
  text?: string
  /** What the server calls that text (`ETag`), to be asked only whether it still says so. */
  tag?: string
  /** Asked for by the document, and answered before anybody was there to draw it. */
  early?: boolean
  /** When such an answer was first taken. */
  taken?: number
  /** What a reader made of its answers, where only running it again could make it (`recall`). */
  made?: unknown
  /** The raw answers a combined reading was made from. */
  inputs?: Receipt[]
}

/** A poll can check its inputs without keeping their full responses alive. */
export type Receipt = { current: boolean }
type Entry = Kept & {
  size: number
  reads: readonly string[]
  receipt?: Receipt
}

/** The trail of what was done, which any change adds to. */
const AUDIT = /^\/audit(\/|$)/

/**
 * Sections whose changes reach only their own reads. Everything else on a host is tangled: a
 * container started is a site answering, a port open and a project live. Those drop everything.
 */
const CONTAINED: [changed: RegExp, reaches: RegExp][] = [
  [/^\/audit\/$/, AUDIT],
  [/^\/account\/hub-signin$/, /^\/(account|tokens|dashboard-users|auth|dashboard\/hub)(\/|$)/],
  // An account's own settings, keys and sessions, and who else has an account.
  [
    /^\/(account|tokens|dashboard-users|auth\/2fa)(\/|$)/,
    /^\/(account|tokens|dashboard-users|auth)(\/|$)/,
  ],
  // A drawing saves itself at every pause of the pen.
  [/^\/boards(\/|$)/, /^\/boards(\/|$)/],
  // Where things were put on a picture, and which folders are pinned or coloured.
  [/^\/map\/layout$/, /^\/map(\/|$)/],
  [/^\/files\/(bookmarks|colours)(\/|$)/, /^\/files\/places$/],
  [/^\/dashboard\/usage-ping$/, /^\/dashboard\/usage-ping$/],
]

/**
 * POSTs whose question does not fit an address. Match the whole route because a volume can be
 * named "preview", and a pull request's preview actually builds an environment. The first
 * group still adds to the audit trail. The others skip the record on success.
 */
const RECORDED_READS = [
  /^\/assistant\/models$/,
  /^\/certificates\/(decode|import\/inspect|issue\/preview)$/,
  /^\/databases\/\d+\/explain\/(index-candidates|what-if)$/,
  /^\/databases\/\d+\/orm$/,
  /^\/deploy\/(\d+\/removal-plan|(game\/)?import\/preview)$/,
  /^\/firewall\/plans\/preview$/,
  /^\/network\/(ipam|protection|routing\/(routes|rules))\/preview$/,
  /^\/network\/probe$/,
  /^\/proxy\/(settings|sites|sites\/import|streams)\/preview$/,
  /^\/proxy\/sites\/preflight$/,
  /^\/proxy\/validate$/,
]
const ASKS_ONLY = [
  ...RECORDED_READS,
  /^\/databases\/\d+\/(access\/preview|classify|imports\/inspect|redis\/classify)$/,
  /^\/databases\/\d+\/mongo\/(aggregate\/preview|command\/classify|count|document|explain|find|schema|validation\/check)$/,
  /^\/databases\/\d+\/(rows\/sql|seed\/plan)$/,
  /^\/docker\/(containers\/preview|stacks\/[^/]+\/validate)$/,
  /^\/git\/patch\/check$/,
  /^\/network\/dns\/(dnssec-chain|hosts\/preview|lookup|tls-check|verification-plan)$/,
  /^\/network\/(gateway|protection\/sessions)\/preview$/,
]

/** Read to decide something with, so never drawn from memory. */
const DECIDES =
  /\/(preview|plan|[a-z]+-plan|promotion|settings-drift|prune|current|uninstall|approvals)(\/|$)/

/**
 * Not worth keeping, or wrong a moment later: a search through a window that moves with the clock,
 * whose address never comes round again, who is signed in, the state of a session that is opened
 * by what the answer says (a shell, a screen), and a Redis key, whose idle time and expiry are
 * counted from the moment it was read.
 */
const PASSING =
  /^\/(logs\/search|terminal|auth|remote-desktop\/computers\/[^/]+\/stream|databases\/\d+\/keys\/meta)(\/|$)/

const pathOf = (address: string) => address.split("?", 1)[0]

/**
 * The name an address is remembered under: itself, with a moment in its query said as how long
 * ago it is, to the minute. "The last hour" is asked for with a new moment every time, and by its
 * letters it would never be the same question twice. A range somebody picked is a fixed moment,
 * further back each minute, and so is only ever itself.
 *
 * `refresh=1` asks the server to look past its own memory. It is the same question, and its
 * answer is the newer one to remember.
 */
export function nameOfAddress(address: string, now: number): string {
  if (!address.includes("?")) return address
  return address
    .replace(/([?&])refresh=1(&|$)/, (_, before, after) => (after ? before : ""))
    .replace(
      /=(\d{4}-\d\d-\d\dT\d\d(?::|%3A)\d\d(?::|%3A)\d\d(?:\.\d+)?Z)(?=[&\n]|$)/g,
      (_, moment: string) => {
        const ago = now - Date.parse(moment.replaceAll("%3A", ":"))
        return `=${Math.round(ago / 60_000)} min ago`
      },
    )
}

/** Whether an answer at this address may be drawn again later. */
export function mayKeep(address: string): boolean {
  const path = pathOf(address)
  return !DECIDES.test(path) && !PASSING.test(path)
}

/** Whether a request that is not a read can have changed what a read answers. */
export function changesSomething(path: string, method?: string): boolean {
  if (method?.toUpperCase() !== "POST") return true
  const asked = pathOf(path)
  return !ASKS_ONLY.some((route) => route.test(asked))
}

/** Which kept addresses a change to this path can have altered. */
export function reachOf(path: string): (address: string) => boolean {
  const changed = pathOf(path)
  const contained = CONTAINED.find(([section]) => section.test(changed))
  if (!contained) return () => true
  return (address) => contained[1].test(pathOf(address)) || AUDIT.test(pathOf(address))
}

/** What one tab of a browser tells the others: a change it made, or that all is to be forgotten. */
export type News = { changed: string } | { forgotten: true }

/** A write can reach every address without replacing the session that is reading them. */
type Dropped = (
  reached: (address: string) => boolean,
  session?: "here" | "elsewhere",
  reason?: "change" | "refusal",
  retired?: ReadonlySet<Receipt>,
) => void

export function createAnswers({
  tell = undefined as ((news: News) => void) | undefined,
  recheck = undefined as (() => void) | undefined,
  now = Date.now,
  keep = KEEP_MS,
  budget = BUDGET,
  largest = LARGEST,
  every = undefined as ((run: () => void, ms: number) => unknown) | undefined,
} = {}) {
  // In the order they were last used, which a Map keeps when an entry is taken out and put back.
  const kept = new Map<string, Entry>()
  // A plan, an empty reply or an oversized result must never be remembered. Its
  // readers still need to know about a later refusal before they use the result.
  const transient = new Map<string, Receipt & { displayed?: Receipt }>()
  const key = (address: string) => nameOfAddress(address, now())
  const listeners = new Set<Dropped>()
  let session = new AbortController()
  let size = 0
  let changes = 0
  let auditOnly = 0

  // A recorded preview adds an entry to the trail. It must retire a pending
  // audit GET without making unrelated reads and saves start over.
  const mark = (address?: string) =>
    address && AUDIT.test(pathOf(address)) ? changes + auditOnly : changes

  const remove = (name: string, retained?: Receipt) => {
    const pending = transient.get(name)
    if (pending) {
      pending.current = false
      transient.delete(name)
    }
    const entry = kept.get(name)
    if (!entry) return
    if (entry.receipt && entry.receipt !== retained) entry.receipt.current = false
    size -= entry.size
    kept.delete(name)
  }

  const lookUp = (name: string): Entry | undefined => {
    const entry = kept.get(name)
    if (!entry) return undefined
    if (now() - entry.at > keep || entry.inputs?.some((input) => !input.current)) {
      remove(name)
      return undefined
    }
    kept.delete(name)
    kept.set(name, entry)
    return entry
  }

  const dropReached = (path: string) => {
    if (pathOf(path) === "/audit/") auditOnly++
    else changes++
    const reached = reachOf(path)
    // A mounted form can keep showing what this write just retired. An
    // earlier replacement or eviction must never be undone by a later write.
    const retired = new Set<Receipt>()
    const drop = (name: string) => {
      const check = transient.get(name)
      const receipt = check ?? kept.get(name)?.receipt
      if (receipt?.current) {
        retired.add(receipt)
        if (check?.displayed) retired.add(check.displayed)
      }
      remove(name)
    }
    for (const name of transient.keys()) if (reached(name)) drop(name)
    for (const [name, { reads }] of [...kept]) if (reads.some(reached)) drop(name)
    for (const listener of listeners) listener(reached, undefined, "change", retired)
  }

  const dropAll = (origin?: "here" | "elsewhere") => {
    changes++
    for (const receipt of transient.values()) receipt.current = false
    transient.clear()
    for (const entry of kept.values()) if (entry.receipt) entry.receipt.current = false
    kept.clear()
    size = 0
    if (origin) {
      const before = session
      session = new AbortController()
      before.abort(new DOMException("The session changed. Try again.", "AbortError"))
    }
    for (const listener of listeners) listener(() => true, origin, "refusal")
  }

  every?.(() => {
    for (const name of transient.keys()) remove(name)
    for (const [name, { at }] of [...kept]) if (now() - at > keep) remove(name)
  }, SWEEP_MS)

  return {
    /** The name used to order overlapping reads, fixed when the request sets off. */
    key,

    /**
     * Taken when a read sets off and handed back with its answer: an answer that left before a
     * change and lands after it is the picture from before, and is not kept.
     */
    mark,

    /** A write may ask again after a mutation, but must never continue as another account. */
    session: () => session.signal,

    /**
     * Keeps an answer under its address, or under a name for what was made of several (`reads`
     * says which, so a change to any of them drops it).
     */
    keep(
      under: string,
      { size: length, reads = [under], ...answer }: Omit<Entry, "at" | "reads"> & Partial<Entry>,
      whenAsked: number,
    ) {
      // Combined readings use the ordinary mark and also validate each input.
      if (whenAsked !== (answer.made === undefined ? mark(under) : changes)) return
      const name = key(under)
      // Only a raw answer needs its exact URL for freshness and conditional requests. A result
      // made from it depends on every spelling of that question, including refresh=1.
      const dependencies = answer.made === undefined ? reads : reads.map(key)
      // Another read can replace an input before or after a combined result is stored.
      const inputs: Receipt[] = []
      if (answer.made !== undefined) {
        for (const read of dependencies) {
          const entry = kept.get(read)
          if (!entry) return
          inputs.push((entry.receipt ??= { current: true }))
        }
      }
      const last = kept.get(name)
      // Revalidating the same bytes does not make a form based on them stale.
      const receipt =
        last && answer.text !== undefined && last.text === answer.text ? last.receipt : undefined
      remove(name, receipt)
      if (length > largest) return
      kept.set(name, { at: now(), ...answer, size: length, reads: dependencies, receipt, inputs })
      size += length
      for (const oldest of kept.keys()) {
        if (size <= budget) break
        remove(oldest)
      }
    },

    /** The last answer kept under a name, unless it is too old to draw. */
    recall: (name: string): Kept | undefined => lookUp(key(name)),

    /** A later direct GET can supersede an answer without sharing its own body. */
    retire: remove,

    /** Kept only until the next sweep, and bounded even for a stream of distinct queries. */
    transientReceipt(name: string): Receipt {
      // A one-off recheck before a write replaces the input but has no
      // display of its own. Carry only the last displayed receipt through
      // consecutive checks. It stays invalid for deciding the next write.
      const displayed = transient.get(name)?.displayed ?? lookUp(name)?.receipt
      remove(name)
      const receipt = { current: true, displayed }
      transient.set(name, receipt)
      if (transient.size > 256) remove(transient.keys().next().value!)
      return receipt
    },

    /** A later response can pass this one while a poll waits on its other inputs. */
    receipt(address: string, text: string): Receipt | undefined {
      const entry = kept.get(key(address))
      if (!entry) return undefined
      if (entry.text !== text) return { current: false }
      return (entry.receipt ??= { current: true })
    },

    /** The last answer to this very address if it is young enough to stand for a new one. */
    fresh(address: string): Kept | undefined {
      const entry = kept.get(key(address))
      if (entry?.reads[0] !== address) return undefined
      if (entry.early && now() - entry.at < EARLY_MS) entry.taken ??= now()
      return now() - (entry.taken ?? entry.at) < FRESH_MS ? entry : undefined
    },

    /** The last answer to this very address, if the server gave it a name to be asked by. */
    tagged(address: string): { text: string; tag: string } | undefined {
      const { text, tag, reads } = kept.get(key(address)) ?? {}
      return text && tag && reads?.[0] === address ? { text, tag } : undefined
    },

    /** This tab sent, or finished, something that changes the server. */
    changed(path: string) {
      dropReached(path)
      tell?.({ changed: path })
    },

    /**
     * The server refused this address, or says there is nothing there. An account refused what it
     * was allowed a moment ago has lost a permission, and which others went with it is not known:
     * then nothing is drawn from memory until it has been answered again.
     */
    refused(address: string, { status }: { status?: number } = {}) {
      const name = key(address)
      const allowed = kept.has(name) || transient.has(name)
      // The session recheck decides whether the account changed. Restarting active polls on
      // every 401 would make a refused request immediately ask itself again.
      if (status === 401) return dropAll()
      if (status === 403 && allowed) {
        dropAll()
        // A permission can disappear without the cookie expiring. Ask for the role again,
        // but only a confirmed change should interrupt work in this or another tab.
        recheck?.()
        return
      }
      remove(name)
      for (const [made, { reads }] of [...kept]) if (reads.includes(name)) remove(made)
      for (const listener of listeners)
        listener((candidate) => key(candidate) === name, undefined, "refusal")
    },

    /** Everything goes: the account signed out, changed, or may no longer do what it could. */
    forget({ announce = true } = {}) {
      dropAll("here")
      if (announce) tell?.({ forgotten: true })
    },

    /** Another tab did one of these. Said to nobody else. */
    hear(news: News) {
      if ("changed" in news) dropReached(news.changed)
      else dropAll("elsewhere")
    },

    /** Told which addresses are no longer to be drawn, for a cache kept beside this one. */
    onDropped(listener: Dropped) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    /** For tests and for measuring. */
    held: () => ({ count: kept.size, size }),
  }
}

// The tabs of one browser share its session: what one changes, and its signing out, is as true
// for the others. A path and nothing else is said, and only to this origin's own pages.
export const ANSWERS_CHANNEL = "jd.answers"

const inBrowser = typeof window !== "undefined"

const otherTabs =
  inBrowser && typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel(ANSWERS_CHANNEL)
    : undefined

/** This tab's. */
export const answers = createAnswers({
  tell: (news) => otherTabs?.postMessage(news),
  recheck: () => {
    if (typeof window !== "undefined") window.dispatchEvent(new Event("jd:authentication-lost"))
  },
  every: inBrowser ? setInterval : undefined,
})

if (otherTabs) otherTabs.onmessage = ({ data }: MessageEvent<News>) => answers.hear(data)

/**
 * A change leaves: what is remembered goes as it does, and again as it ends, which the caller says
 * with what this returns. Until then whatever is to be written on top of it waits (`lib/in-turn.ts`).
 */
export function changing(path: string, method?: string): () => void {
  if (!changesSomething(path, method)) {
    // The audit middleware records some questions. Only the trail changes,
    // when the request ends. The form asking the question stays put.
    const recorded = RECORDED_READS.some((route) => route.test(pathOf(path)))
    return recorded ? () => answers.changed("/audit/") : () => {}
  }
  answers.changed(path)
  const ended = writes.leaves(path)
  return () => {
    answers.changed(path)
    ended()
  }
}

/**
 * For a change sent past `lib/api.ts`, with the one browser transport that reports an upload's
 * progress. Called before the request's own handlers are set, so whoever is told that it ended
 * already finds nothing of before.
 */
export function changedBy(request: XMLHttpRequest, path: string) {
  const ended = changing(path)
  for (const end of ["load", "error", "abort", "timeout"]) request.addEventListener(end, ended)
}
