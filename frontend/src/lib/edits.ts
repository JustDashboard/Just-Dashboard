/**
 * What somebody did to the fields of a form, and nothing else of it.
 *
 * A form that copies what was read into a draft holds every field of it, and can no longer tell
 * the one that was typed in from the ones that were only there. Its Save then sends all of them as
 * they were when it opened, over whatever somebody else changed since. So only the edits are kept,
 * each with what the field said when it was begun: a field nobody touched follows what is read, and
 * who sends an edit can see whether what it was made on still holds.
 */
export type Edit<V> = { from: V; to: V }
export type Edits<T> = { readonly [K in keyof T]?: Edit<T[K]> }

const same = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)

const keysOf = <T extends object>(one: T) => Object.keys(one) as (keyof T)[]

/**
 * `edits` with `patch` put over them. A field that is put back to what it began from, or to what
 * is `saved` now, is no edit any more: it would be sent over a value set since.
 *
 * Where somebody is `typing`, one that is back at its beginning is held until the field is left
 * (`left`). On the way from 42 to 48 it says 4 for one key, and let go at that key it would say
 * what was saved meanwhile, under the hand that is typing.
 */
export function edited<T extends object>(
  edits: Edits<T>,
  saved: T,
  patch: Partial<T>,
  typing = false,
): Edits<T> {
  const next: { [K in keyof T]?: Edit<T[K]> } = { ...edits }
  for (const key of keysOf(patch)) {
    const to = patch[key] as T[typeof key]
    const from = (next[key] ?? { from: saved[key] }).from
    const back = same(to, from)
    if (back ? !typing : same(to, saved[key])) delete next[key]
    else next[key] = { from, to }
  }
  return next
}

/** The fields somebody typed in, as they left them. */
export function typed<T extends object>(edits: Edits<T>): Partial<T> {
  const fields: Partial<T> = {}
  for (const key of keysOf(edits)) fields[key as keyof T] = edits[key]!.to
  return fields
}

/** The edits with what they began from set to what is `now`. */
export function rebased<T extends object>(edits: Edits<T>, now: Partial<T>): Edits<T> {
  const next: { [K in keyof T]?: Edit<T[K]> } = { ...edits }
  for (const key of keysOf(now)) {
    const edit = next[key]
    if (edit) next[key] = { ...edit, from: now[key] as T[typeof key] }
  }
  return next
}

/** The edits `stays` says so of. The same object where that is all of them. */
function only<T extends object>(
  edits: Edits<T>,
  stays: (key: keyof T, edit: Edit<T[keyof T]>) => boolean,
): Edits<T> {
  const left = keysOf(edits).filter((key) => stays(key, edits[key]!))
  if (left.length === keysOf(edits).length) return edits
  return Object.fromEntries(left.map((key) => [key, edits[key]])) as Edits<T>
}

/** Without those the server says by itself now. One that was only put back is still held. */
export const standing = <T extends object>(edits: Edits<T>, saved: T) =>
  only(edits, (key, { from, to }) => same(to, from) || !same(to, saved[key]))

/** Once the field is left: without those that were only put back. */
export const left = <T extends object>(edits: Edits<T>) =>
  only(edits, (_, { from, to }) => !same(to, from))

/** Those that are to be saved: neither put back, nor what the server says by itself now. */
export const unsaved = <T extends object>(edits: Edits<T>, saved: T) => left(standing(edits, saved))

/**
 * The edits once those in `sent` are saved: what was typed since, as an edit of what was sent.
 * `shown` is what the fields say by now. A field that was put back meanwhile is no edit any more,
 * and that it was is only to be seen there.
 */
export function since<T extends object>(edits: Edits<T>, sent: Edits<T>, shown: T): Edits<T> {
  const next: { [K in keyof T]?: Edit<T[K]> } = { ...edits }
  for (const key of keysOf(sent)) {
    const saved = sent[key]!.to
    if (same(shown[key], saved)) delete next[key]
    else next[key] = { from: saved, to: shown[key] }
  }
  return next
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Object.prototype.toString.call(value) === "[object Object]"

/**
 * A draft that is held whole, once it was saved as `sent`: what is saved by now in its place, and
 * over that what was typed while the save was on its way. Each field of an object is looked at by
 * itself, and so is each row of a list; anything else was typed in since or it was not.
 */
export function afterSave<T>(draft: T, sent: T, saved: T): T {
  if (same(draft, sent)) return saved
  if (isRecord(draft) && isRecord(sent) && isRecord(saved)) {
    const keys = new Set([...Object.keys(draft), ...Object.keys(sent), ...Object.keys(saved)])
    return Object.fromEntries(
      [...keys]
        .map((key) => [key, (same(draft[key], sent[key]) ? saved : draft)[key]])
        .filter(([, value]) => value !== undefined),
    ) as T
  }
  if (Array.isArray(draft) && Array.isArray(sent) && Array.isArray(saved))
    return rowsAfterSave(draft, sent, saved) as T
  return draft
}

/**
 * The rows of a list. The server may have sorted them, and somebody may have taken one out or put
 * one in meanwhile, so a row is found by what it says and not by its place: what was typed in one
 * must never end up in another.
 */
function rowsAfterSave(draft: unknown[], sent: unknown[], saved: unknown[]): unknown[] {
  const was = paired(draft, sent, 0.49)
  const is = paired(sent, saved, 0)
  const rows = draft.flatMap((row, place) => {
    const from = was[place]
    const at = from < 0 ? -1 : is[from]
    if (at >= 0) return [{ at, row: afterSave(row, sent[from], saved[at]) }]
    // One the save itself dropped is gone, unless it was typed in since.
    return from >= 0 && same(row, sent[from]) ? [] : [{ at: saved.length, row }]
  })
  const added = saved.flatMap((row, at) => (is.includes(at) ? [] : [{ at, row }]))
  // In the order the server gave them, where nobody has moved one since. New ones come last.
  const order = was.map((from) => (from < 0 ? sent.length : from))
  const moved = order.some((from, place) => place > 0 && from < order[place - 1])
  const all = [...rows, ...added]
  return (moved ? all : all.sort((a, b) => a.at - b.at)).map(({ row }) => row)
}

/** A field as it is compared to tell rows apart: the server trims some, and writes names small. */
const plain = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : JSON.stringify(value)

/** How much of two rows is the same, from 0 to 1. */
function alike(a: unknown, b: unknown): number {
  if (!isRecord(a) || !isRecord(b)) return plain(a) === plain(b) ? 1 : 0
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  return keys.filter((key) => plain(a[key]) === plain(b[key])).length / (keys.length || 1)
}

/** For each of `rows` its place in the list as it is `now`, edited and sorted as it may be, or -1. */
export const sameRows = (rows: unknown[], now: unknown[]) => paired(rows, now, 0)

/**
 * For each of `rows` the place in `among` of the one it is, or -1. First those that say the same,
 * then the most alike of which more than `enough` is the same. Where nothing is `enough` and there
 * are as many of the others, each of them is one: those left over go by their order.
 */
function paired(rows: unknown[], among: unknown[], enough: number): number[] {
  const found = rows.map(() => -1)
  const pairs = rows
    .flatMap((row, place) =>
      among.map((other, at) => ({ place, at, likeness: same(row, other) ? 2 : alike(row, other) })),
    )
    .filter(({ likeness }) => likeness > enough)
    .sort((a, b) => b.likeness - a.likeness || Math.abs(a.place - a.at) - Math.abs(b.place - b.at))
  for (const { place, at } of pairs) if (found[place] < 0 && !found.includes(at)) found[place] = at
  if (enough > 0 || rows.length !== among.length) return found
  const over = among.map((_, at) => at).filter((at) => !found.includes(at))
  return found.map((at) => (at < 0 ? over.shift()! : at))
}
