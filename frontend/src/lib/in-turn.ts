/**
 * Writes that are built on what was read, one after another.
 *
 * A switch that saves its whole row reads the row, changes one field and sends the row back. Two of
 * those pressed within the time the first one takes would both read the row from before, and the
 * second would put back what the first had just changed. So a read that a write is built on waits
 * for two things (`PollState.fresh`):
 *
 *  - whoever read the same thing for a write before it has sent that write, and it has ended;
 *  - no write of this tab is out to the same resource, however it was built: one whose address
 *    begins with the read's, or the other way about.
 *
 * It waits for as long as they take. A write that hangs holds up the next one to the same thing,
 * which could not be built on anything that is known.
 */

const pathOf = (address: string) => {
  const path = address.split("?", 1)[0].replace(/\/+$/, "")
  // The shared places read includes both lists, which are saved at sibling addresses.
  return /^\/files\/(bookmarks|colours)(\/|$)/.test(path) ? "/files/places" : path
}

/** Whether a change at one of two paths is a change of, or within, the other. */
const near = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

type Write = { path: string; ended: Promise<void> }
type Turn = { paths: string[]; ended: Promise<void> }
type Guard = { session: AbortSignal; mark: () => number }
type Read<T> = (signal: AbortSignal) => Promise<T>
type Input = { current: boolean }

// Each attempt has its own signal. Keep the validity of all its GETs, including
// one-off reads and parallel inputs that can be replaced while another is out.
const inputs = new WeakMap<AbortSignal, Input[]>()
export const turnInputs = (signal?: AbortSignal | null) => (signal ? inputs.get(signal) : undefined)

const allEnded = (work: (Write | Turn)[]) => Promise.all(work.map(({ ended }) => ended))

/** A queued read can be waiting on another write whose lifetime it does not control. */
function duringSession<T>(pending: Promise<T>, guard?: Guard): Promise<T> {
  if (!guard) return pending
  const { session } = guard
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(session.reason)
    if (session.aborted) stop()
    else session.addEventListener("abort", stop, { once: true })
    void pending.then(resolve, reject).finally(() => session.removeEventListener("abort", stop))
  })
}

export function createTurns(later: (run: () => void) => void = (run) => setTimeout(run, 0)) {
  const out = new Set<Write>()
  // Keep each turn, even one whose fetcher has yet to name an address. Cancelling a queued
  // turn must not hide another that is still reading the same row.
  const turns = new Set<Turn>()
  /** For each turn that waits for its write to leave, what has left since. */
  const watches = new Map<Write[], { paths: string[]; receipts: Input[] }>()

  const ofPath = (paths: string[]) => (write: Write) => paths.some((path) => near(path, write.path))

  // The cache checks this when it keeps an answer. Its caller also needs the check: otherwise
  // an answer the cache rejected can still be sent back as a whole row, undoing the newer edit.
  const current = async <T>(paths: string[], read: Read<T>, guard?: Guard) => {
    const same = ofPath(paths)
    for (let attempt = 0; attempt < 3; attempt++) {
      // Even an empty wait yields to a write leaving in this same turn. Check again without
      // yielding between the last look, taking the mark and starting the read.
      let waiting = [...out].filter(same)
      do {
        await duringSession(allEnded(waiting), guard)
        guard?.session.throwIfAborted()
        waiting = [...out].filter(same)
      } while (waiting.length)
      const mark = guard?.mark()
      const signal = AbortSignal.any(guard ? [guard.session] : [])
      const receipts: Input[] = []
      inputs.set(signal, receipts)
      const result = await duringSession(read(signal), guard)
      guard?.session.throwIfAborted()
      if (mark !== guard?.mark()) continue
      if (receipts.some((receipt) => !receipt.current))
        throw new Error("The data changed while it was being read. Try again.")
      return { result, receipts }
    }
    throw new Error("The data kept changing while it was being read. Try again.")
  }

  return {
    /** A full load would lose a save even while it is queued or reading what to send. */
    out: () => out.size > 0 || turns.size > 0,

    /** A later GET can settle between returning the answer and sending the write. */
    superseded(address: string) {
      const path = pathOf(address)
      for (const [left, { paths, receipts }] of watches) {
        const same = ofPath(paths)
        if (
          !left.some(same) &&
          paths.some((p) => near(p, path)) &&
          receipts.some((r) => !r.current)
        )
          return true
      }
      return false
    },

    /** A write leaves. Returns what says that it has ended. */
    leaves(address: string): () => void {
      let over = () => {}
      const write = { path: pathOf(address), ended: new Promise<void>((done) => (over = done)) }
      out.add(write)
      for (const left of watches.keys()) left.push(write)
      return () => {
        out.delete(write)
        over()
      }
    },

    /** Reads what an editor opens on, once what is out to the same resource has ended. */
    async afterWrites<T>(addresses: string[], read: Read<T>, guard?: Guard): Promise<T> {
      return (await current(addresses.map(pathOf), read, guard)).result
    },

    /**
     * Reads what a write is built on, when it is that write's turn. The turn lasts until the write
     * has ended. It is known by leaving as soon as its maker has the answer, before anything else
     * can run; a maker that sends nothing then gives the turn up. Only that one is waited for: an
     * upload that happens to leave in the same moment, or after it, is nobody's turn.
     */
    async inTurn<T>(addresses: string[], read: Read<T>, guard?: Guard): Promise<T> {
      guard?.session.throwIfAborted()
      const paths = addresses.map(pathOf)
      const before = [...turns].filter((other) => paths.some((path) => other.paths.includes(path)))
      let pass = () => {}
      const mine = { paths, ended: new Promise<void>((done) => (pass = done)) }
      turns.add(mine)
      const left: Write[] = []
      const finish = () => {
        if (!turns.delete(mine)) return
        watches.delete(left)
        guard?.session.removeEventListener("abort", finish)
        pass()
      }
      // The session can end even after the answer was given back. Stop watching before the
      // next account sends anything. Writes already out still hold the tab in their own right.
      guard?.session.addEventListener("abort", finish, { once: true })
      try {
        await duringSession(allEnded(before), guard)
        const { result, receipts } = await current(paths, read, guard)
        guard?.session.throwIfAborted()
        // Noted as they leave: on a busy page one may have ended again by the time of the look, and
        // an upload would be taken for it.
        watches.set(left, { paths, receipts })
        later(() => {
          if (!watches.delete(left)) return
          // A write may have an address of its own ("/restart"), so what is not near counts too,
          // where nothing nearer has left.
          const made = left.find(ofPath(paths)) ?? left[0]
          if (made) void made.ended.then(finish)
          else finish()
        })
        return result
      } catch (error) {
        // A cancelled or failed read can have no write. Do not adopt a different owner's upload.
        finish()
        throw error
      }
    },
  }
}

/** This tab's. */
export const writes = createTurns()
