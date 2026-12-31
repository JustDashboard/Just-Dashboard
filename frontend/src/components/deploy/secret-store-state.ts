import type { SecretStore, SecretStoreOutcome } from "@/lib/types"
import { shortAge } from "@/components/deploy/short-age"

/**
 * What a store's row and the section say about it, kept apart
 * from the page so it is tested in `bun test src`. The sentence a store's
 * popover reads out is `storeHealth`'s in `secret-stores.ts`; this is the one
 * word beside the dot, who reads the stores, and the state beside the page's
 * name.
 */

type Tried = Pick<SecretStore, "test" | "lastRead">

/** The newest thing tried against a store: a run's read or a Test, whichever is later. */
export function storeLatest(store: Tried): SecretStoreOutcome | undefined {
  const { lastRead: read, test } = store
  if (read && test) return Date.parse(read.at) >= Date.parse(test.at) ? read : test
  return read ?? test
}

export type StoreState = "answering" | "refused" | "untested"

export function storeState(store: Tried): StoreState {
  const latest = storeLatest(store)
  if (!latest) return "untested"
  return latest.ok ? "answering" : "refused"
}

/** The dot and the word in a store's state column: "Answering", "Refused 2m ago". */
export function storeStateWord(
  store: Tried,
  now = Date.now(),
): { tone: "running" | "warning" | "unknown"; label: string } {
  const latest = storeLatest(store)
  if (!latest) return { tone: "unknown", label: "Not tested" }
  if (latest.ok) return { tone: "running", label: "Answering" }
  return { tone: "warning", label: `Refused ${shortAge(latest.at, now)} ago` }
}

/** The page's one state, beside its name: what refused, or how many answer. */
export function storesState(stores: Tried[]): {
  tone: "running" | "warning" | "unknown"
  label: string
} {
  const count = (state: StoreState) => stores.filter((store) => storeState(store) === state).length
  const refused = count("refused")
  if (refused > 0) return { tone: "warning", label: `${refused} refused` }
  const answering = count("answering")
  if (answering === 0) return { tone: "unknown", label: "Not tested" }
  return {
    tone: "running",
    label: answering === stores.length ? "All answering" : `${answering} answering`,
  }
}

export type StoreReader = {
  projectId: number
  projectName: string
  /** How many of its variables read a store. */
  variables: number
  /** The stores it reads, by id. */
  stores: number[]
  /** One of the stores it reads last refused, so its next run cannot read it. */
  refused: boolean
}

/**
 * The projects that read the stores, each once with how many of its
 * variables do, in the order the stores first name them.
 */
export function storeReaders(
  stores: (Pick<SecretStore, "id" | "usedBy"> & Tried)[],
): StoreReader[] {
  const readers = new Map<number, StoreReader>()
  for (const store of stores) {
    const refused = storeState(store) === "refused"
    for (const use of store.usedBy) {
      const reader = readers.get(use.projectId) ?? {
        projectId: use.projectId,
        projectName: use.projectName,
        variables: 0,
        stores: [],
        refused: false,
      }
      reader.variables += 1
      if (!reader.stores.includes(store.id)) reader.stores.push(store.id)
      reader.refused ||= refused
      readers.set(use.projectId, reader)
    }
  }
  return [...readers.values()]
}
