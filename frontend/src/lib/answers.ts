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
}

type Entry = Kept & { size: number; reads: readonly string[] }

/**
 * Sections whose changes reach only their own reads. Everything else on a host is tangled: a
 * container started is a site answering, a port open and a project live. Those drop everything.
 */
const CONTAINED: [changed: RegExp, reaches: RegExp][] = [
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

/** The trail of what was done, which any change adds to. */
const AUDIT = /^\/audit(\/|$)/

/**
 * Requests that are sent as a POST because their question does not fit an address, and that
 * change nothing: a preview, a validation, a count. The last word of the path says so.
 */
const ASKS_ONLY =
  /\/(preview|validate|explain|what-if|index-candidates|count|find|lookup|probe|inspect|classify|tls-check|verification-plan|removal-plan)$/

/**
 * Requests whose last word says they only ask, and that act: a pull request's preview is an
 * environment built for it, and a plan measured by running its statement has run it.
 */
const ACTS = /^\/(deploy\/[^/]+\/pull-requests\/[^/]+\/preview|databases\/[^/]+\/explain)$/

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
export function changesSomething(path: string): boolean {
  const asked = pathOf(path)
  return ACTS.test(asked) || !ASKS_ONLY.test(asked)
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

export function createAnswers({
  tell = undefined as ((news: News) => void) | undefined,
  now = Date.now,
  keep = KEEP_MS,
  budget = BUDGET,
  largest = LARGEST,
  every = undefined as ((run: () => void, ms: number) => unknown) | undefined,
} = {}) {
  // In the order they were last used, which a Map keeps when an entry is taken out and put back.
  const kept = new Map<string, Entry>()
  const listeners = new Set<(reached: (address: string) => boolean) => void>()
  let size = 0
  let changes = 0

  const remove = (name: string) => {
    const entry = kept.get(name)
    if (!entry) return
    size -= entry.size
    kept.delete(name)
  }

  const lookUp = (name: string): Entry | undefined => {
    const entry = kept.get(name)
    if (!entry) return undefined
    if (now() - entry.at > keep) {
      remove(name)
      return undefined
    }
    kept.delete(name)
    kept.set(name, entry)
    return entry
  }

  const dropReached = (path: string) => {
    changes++
    const reached = reachOf(path)
    for (const [name, { reads }] of [...kept]) if (reads.some(reached)) remove(name)
    for (const listener of listeners) listener(reached)
  }

  const dropAll = () => {
    changes++
    kept.clear()
    size = 0
    for (const listener of listeners) listener(() => true)
  }

  every?.(() => {
    for (const [name, { at }] of [...kept]) if (now() - at > keep) remove(name)
  }, SWEEP_MS)

  return {
    /**
     * Taken when a read sets off and handed back with its answer: an answer that left before a
     * change and lands after it is the picture from before, and is not kept.
     */
    mark: () => changes,

    /**
     * Keeps an answer under its address, or under a name for what was made of several (`reads`
     * says which, so a change to any of them drops it).
     */
    keep(
      under: string,
      { size: length, reads = [under], ...answer }: Omit<Entry, "at" | "reads"> & Partial<Entry>,
      mark: number,
    ) {
      if (mark !== changes) return
      const name = nameOfAddress(under, now())
      remove(name)
      if (length > largest) return
      kept.set(name, { at: now(), ...answer, size: length, reads })
      size += length
      for (const oldest of kept.keys()) {
        if (size <= budget) break
        remove(oldest)
      }
    },

    /** The last answer kept under a name, unless it is too old to draw. */
    recall: (name: string): Kept | undefined => lookUp(nameOfAddress(name, now())),

    /** The last answer to this very address if it is young enough to stand for a new one. */
    fresh(address: string): Kept | undefined {
      const entry = kept.get(nameOfAddress(address, now()))
      if (entry?.reads[0] !== address) return undefined
      if (entry.early && now() - entry.at < EARLY_MS) entry.taken ??= now()
      return now() - (entry.taken ?? entry.at) < FRESH_MS ? entry : undefined
    },

    /** The last answer to this very address, if the server gave it a name to be asked by. */
    tagged(address: string): { text: string; tag: string } | undefined {
      const { text, tag, reads } = kept.get(nameOfAddress(address, now())) ?? {}
      return text && tag && reads?.[0] === address ? { text, tag } : undefined
    },

    /** This tab sent, or finished, something that changes the server. */
    changed(path: string) {
      if (!changesSomething(path)) return
      dropReached(path)
      tell?.({ changed: path })
    },

    /**
     * The server refused this address, or says there is nothing there. An account refused what it
     * was allowed a moment ago has lost a permission, and which others went with it is not known:
     * then nothing is drawn from memory until it has been answered again.
     */
    refused(address: string, { status }: { status?: number } = {}) {
      const name = nameOfAddress(address, now())
      const allowed = kept.has(name)
      if (status === 401 || (status === 403 && allowed)) return this.forget()
      remove(name)
      for (const [made, { reads }] of [...kept]) if (reads.includes(address)) remove(made)
    },

    /** Everything goes: the account signed out, changed, or may no longer do what it could. */
    forget() {
      dropAll()
      tell?.({ forgotten: true })
    },

    /** Another tab did one of these. Said to nobody else. */
    hear(news: News) {
      if ("changed" in news) dropReached(news.changed)
      else dropAll()
    },

    /** Told which addresses are no longer to be drawn, for a cache kept beside this one. */
    onDropped(listener: (reached: (address: string) => boolean) => void) {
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
  every: inBrowser ? setInterval : undefined,
})

if (otherTabs) otherTabs.onmessage = ({ data }: MessageEvent<News>) => answers.hear(data)

/**
 * A change leaves: what is remembered goes as it does, and again as it ends, which the caller says
 * with what this returns. Until then whatever is to be written on top of it waits (`lib/in-turn.ts`).
 */
export function changing(path: string): () => void {
  if (!changesSomething(path)) return () => {}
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
