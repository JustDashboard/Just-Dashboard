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
  // Which row is which is only known while the list kept its rows.
  if (Array.isArray(draft) && Array.isArray(sent) && Array.isArray(saved)) {
    if (sent.length !== saved.length) return draft
    return draft.map((row, place) => {
      const at = sent.findIndex((one) => same(one, row))
      if (at >= 0) return saved[at]
      return draft.length === sent.length ? afterSave(row, sent[place], saved[place]) : row
    }) as T
  }
  return draft
}
