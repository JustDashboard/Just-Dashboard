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

const pathOf = (address: string) => address.split("?", 1)[0].replace(/\/+$/, "")

/** Whether a change at one of two paths is a change of, or within, the other. */
const near = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

type Write = { path: string; ended: Promise<void> }

export function createTurns(later: (run: () => void) => void = (run) => setTimeout(run, 0)) {
  const out = new Set<Write>()
  const turns = new Map<string, Promise<void>>()
  /** For each turn that waits for its write to leave, what has left since. */
  const watches = new Set<Write[]>()

  const end = async (which: (write: Write) => boolean) => {
    for (;;) {
      const waiting = [...out].filter(which)
      if (waiting.length === 0) return
      await Promise.all(waiting.map(({ ended }) => ended))
    }
  }

  const ofPath = (paths: string[]) => (write: Write) => paths.some((path) => near(path, write.path))

  return {
    /** Whether one is out: this tab must not be left before it has ended. */
    out: () => out.size > 0,

    /** A write leaves. Returns what says that it has ended. */
    leaves(address: string): () => void {
      let over = () => {}
      const write = { path: pathOf(address), ended: new Promise<void>((done) => (over = done)) }
      out.add(write)
      for (const left of watches) left.push(write)
      return () => {
        out.delete(write)
        over()
      }
    },

    /** Reads what an editor opens on, once what is out to the same resource has ended. */
    async afterWrites<T>(addresses: string[], read: () => Promise<T>): Promise<T> {
      await end(ofPath(addresses.map(pathOf)))
      return read()
    },

    /**
     * Reads what a write is built on, when it is that write's turn. The turn lasts until the write
     * has ended. It is known by leaving as soon as its maker has the answer, before anything else
     * can run; a maker that sends nothing then gives the turn up. Only that one is waited for: an
     * upload that happens to leave in the same moment, or after it, is nobody's turn.
     */
    async inTurn<T>(addresses: string[], read: () => Promise<T>): Promise<T> {
      const paths = addresses.map(pathOf)
      const before = paths.map((path) => turns.get(path))
      let pass = () => {}
      const mine = new Promise<void>((done) => (pass = done))
      for (const path of paths) turns.set(path, mine)
      try {
        await Promise.all(before)
        await end(ofPath(paths))
        return await read()
      } finally {
        // Noted as they leave: on a busy page one may have ended again by the time of the look, and
        // an upload would be taken for it.
        const left: Write[] = []
        watches.add(left)
        later(() => {
          watches.delete(left)
          // A write may have an address of its own ("/restart"), so what is not near counts too,
          // where nothing nearer has left.
          const made = left.find(ofPath(paths)) ?? left[0]
          void Promise.resolve(made?.ended).then(() => {
            for (const path of paths) if (turns.get(path) === mine) turns.delete(path)
            pass()
          })
        })
      }
    },
  }
}

/** This tab's. */
export const writes = createTurns()
