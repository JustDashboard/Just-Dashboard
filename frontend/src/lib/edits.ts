import { parseAddress } from "@/lib/cidr"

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

/** Whether two values say the same. A form that knows more of its fields has its own. */
type Same = (a: unknown, b: unknown) => boolean
type Row = Record<string, unknown>

const same: Same = (a, b) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b)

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

const isRecord = (value: unknown): value is Row =>
  Object.prototype.toString.call(value) === "[object Object]"

/**
 * A draft that is held whole, once it was saved as `sent`: what is saved by now in its place, and
 * over that what was typed while the save was on its way. Each field of an object is looked at by
 * itself, and so is each row of a list; anything else was typed in since or it was not.
 *
 * It is for the answer to the save and for nothing that is read: the server wrote these rows from
 * those, so each of them is there, whatever it says by now.
 */
export function afterSave<T>(draft: T, sent: T, saved: T, equal: Same = same): T {
  if (equal(draft, sent)) return saved
  const over = <V>(now: V, was: V, is: V) => afterSave(now, was, is, equal)
  if (isRecord(draft) && isRecord(sent) && isRecord(saved))
    return eachField([draft, sent, saved], (key) => over(draft[key], sent[key], saved[key])) as T
  const rows = rowsOf(saved, draft, sent)
  if (!rows) return draft
  const [now, typed, went] = rows
  const row = (one: Row, [was]: Row[], is: Row) => over(one, was, is)
  return rowsOver(typed, [went], now, [paired(went, now, ANY, equal)], row, equal) as T
}

/**
 * A draft over what is saved `now`, where it was typed over what was saved then (`on`): what was
 * typed stays, and the rest of it is new. It may have been somebody else who changed it, so a row
 * of a list is only the one it was while it still goes by the same name. What was typed in one
 * that is gone is a row of its own, and never ends up in the one that is there instead.
 *
 * It may also have been this tab: `sent` is what went out of it without a word of whether it was
 * saved, the last one last. Nobody knows, and somebody else may have saved since, so nothing is
 * concluded from the whole. Each field, each row and each word tells by itself: one that said the
 * same all along was not touched here and is as it is now, and any other is as it was typed. At
 * worst that is an edit which is there already, and it is seen; one that was never saved would be
 * gone without a word.
 */
export function carried<T>(draft: T, on: T, now: T, sent: T[] = [], equal: Same = same): T {
  return merged(draft, [on, ...sent], now, equal) as T
}

/** The same for one value of it. `known` is what it said when it was begun, and as it went out. */
function merged(draft: unknown, known: unknown[], now: unknown, equal: Same, line = false) {
  const [on, ...sent] = known
  const went = sent.some((one) => equal(one, draft))
  if (went && trimmed(draft) === trimmed(now)) return now
  if (equal(on, now)) return draft
  if (equal(draft, now)) return now
  if (isRecord(draft) && isRecord(now)) {
    // Where there was none before, one that says all that went out is that one, and the server put
    // something to it, such as the hash of a password. Any other is somebody else's.
    const was = known.filter(isRecord).filter((one) => isRecord(on) || within(one, now, equal))
    // A command is a list of its words, and one value: half of each would be neither.
    const field = (key: string): unknown =>
      merged(
        draft[key],
        was.map((one) => one[key]),
        now[key],
        equal,
        key === "command",
      )
    if (was.length) return eachField([draft, ...was, now], field)
  }
  const words = line ? undefined : entriesOf([now, draft, ...known])
  if (words) return entriesOver(words)
  const rows = rowsOf(now, draft, ...known)
  if (rows) {
    const [is, typed, ...were] = rows
    const stand = were.map((one, list) => {
      // One that was only just put in is not told by its name. Nobody knows who wrote those now.
      const [first] = traced(one, were.slice(0, list + 1), equal)
      const put = one.filter((_, place) => first[place] < 0)
      return paired(one, is, { ...BY_NAME, put }, equal)
    })
    const row = (one: Row, was: Row[], other: Row) => merged(one, was, other, equal) as Row
    return rowsOver(typed, were, is, stand, row, equal)
  }
  if (known.every((one) => equal(one, draft))) return now
  // As the server writes it, where it is nothing that was there before.
  const written = went && !line && agree(draft, now, equal)
  return written && !known.some((one) => equal(one, now)) ? now : draft
}

/** An object made field by field, without those that are nothing. */
function eachField(all: Row[], field: (key: string) => unknown): Row {
  const keys = new Set(all.flatMap((one) => Object.keys(one)))
  return Object.fromEntries(
    [...keys].map((key) => [key, field(key)]).filter(([, value]) => value !== undefined),
  )
}

/** The values where they are lists of addresses, methods or pages: each is in it, or it is not. */
function entriesOf<T extends [unknown, ...unknown[]]>(
  lists: T,
): { [K in keyof T]: unknown[] } | undefined {
  const given = lists.map((list) => list ?? [])
  return given.every(isWords) ? (given as { [K in keyof T]: unknown[] }) : undefined
}

const isWords = (list: unknown): list is (string | number)[] =>
  Array.isArray(list) &&
  list.every((entry) => typeof entry === "string" || typeof entry === "number")

/**
 * The words that are there now, without those that were taken out here, and with those that were put
 * in. `known` is what was saved, and whatever went out since: a word that is in none of it is
 * somebody else's. One that is in all of it and not there any more was taken out by somebody else,
 * and one that is only in some of it was put in here.
 *
 * One that was known and is not there any more, as it was written, may be there as the server writes
 * it. Otherwise two that are written differently are two: names of variables may differ in no more
 * than that.
 */
function entriesOver([now, draft, ...known]: [unknown[], unknown[], ...unknown[][]]) {
  const all = known.flat()
  const gone = all.filter((entry) => !now.includes(entry))
  const was = now.map((entry) =>
    all.includes(entry) ? [entry] : gone.filter((other) => plain(other) === plain(entry)),
  )
  const rewritten = was.flat()
  return [
    ...now.filter(
      (entry, at) =>
        draft.includes(entry) || !was[at].length || was[at].some((other) => draft.includes(other)),
    ),
    ...draft.filter(
      (entry) =>
        !now.includes(entry) &&
        !rewritten.includes(entry) &&
        !known.every((list) => list.includes(entry)),
    ),
  ]
}

/** The values where they are lists of rows. One without any may have been left out. */
function rowsOf(...lists: unknown[]): Row[][] | undefined {
  const given = lists.map((list) => list ?? [])
  const rows = given.every((list) => Array.isArray(list) && list.every(isRecord))
  return rows && given.some((list) => (list as Row[]).length > 0) ? (given as Row[][]) : undefined
}

/**
 * The rows of a list. The server may have sorted them, and somebody may have taken one out or put
 * one in meanwhile, so a row is found by what it says and not by its place: what was typed in one
 * must never end up in another. `stand` says for each row of each list that was `known` which of
 * those `now` it is. One that is there now, was known and is not in the draft was taken out here.
 *
 * One that was put in is another than one somebody else put in, whatever their names: many begin
 * with the same. They are one where the other says all that it does, or has its address. What was
 * put in is over that then (`putOver`).
 */
function rowsOver(
  draft: Row[],
  known: Row[][],
  now: Row[],
  stand: number[][],
  over: (row: Row, was: Row[], now: Row) => Row,
  equal: Same,
): Row[] {
  const from = traced(draft, known, equal)
  const taken = owners(draft, known, now, stand, from, equal)
  const rows = draft.flatMap((row, place) => {
    const was = known.map((rows, list): Row | undefined => rows[from[list][place]])
    const to = taken.indexOf(place)
    if (to >= 0) return [{ at: to, row: over(row, was.filter(isRecord), now[to]) }]
    // One that was there all along is gone, unless it was typed in since.
    if (was.every((one) => one && equal(row, one))) return []
    const address = addressOf(row)
    const at = now.findIndex(
      (other, at) =>
        taken[at] === undefined &&
        addressOf(other) === address &&
        (address !== undefined || within(row, other, equal)),
    )
    if (at < 0) return [{ at: now.length, row }]
    taken[at] = place
    const before = known.slice(1).flat()
    const went = before.filter((one) => address !== undefined && addressOf(one) === address)
    return [{ at, row: putOver(row, now[at], went, equal) }]
  })
  const added = now.flatMap((row, at) => (taken[at] === undefined ? [{ at, row }] : []))
  // In the order the server gave them, where nobody has moved one since. New ones come last.
  const moved = from.some((places, list) => {
    const order = places.map((before) => (before < 0 ? known[list].length : before))
    return order.some((before, place) => place > 0 && before < order[place - 1])
  })
  const all = [...rows, ...added]
  return (moved ? all : all.sort((a, b) => a.at - b.at)).map(({ row }) => row)
}

/**
 * For each of `rows` its place in each of the `lists` that went before it, the last one last. It is
 * followed from one to the one before, as less was done to it in between: after two edits it may be
 * more like another. One that was taken out on the way and put in again is found by its name.
 */
function traced(rows: Row[], lists: Row[][], equal: Same): number[][] {
  let later = rows
  let places = rows.map((_, place) => place)
  return lists
    .toReversed()
    .map((list) => {
      const step = paired(later, list, EDITED, equal)
      const found = places.map((place) => step[place] ?? -1)
      const named = paired(rows, list, BY_NAME, equal)
      places = found.map((at, place) =>
        at >= 0 || found.includes(named[place]) ? at : named[place],
      )
      later = list
      return places
    })
    .toReversed()
}

/**
 * For each row that is there `now` the place in the draft of the one it is, -1 where that was taken
 * out here, and nothing where it is somebody else's. Where a row of the draft could be two of them,
 * as one that was given another name, it is the one that says most of what was known of it.
 */
function owners(
  draft: Row[],
  known: Row[][],
  now: Row[],
  stand: number[][],
  from: number[][],
  equal: Same,
): (number | undefined)[] {
  const first = known.map((rows, list) => traced(rows, known.slice(0, list + 1), equal)[0])
  const claims = known.flatMap((rows, list) =>
    rows.flatMap((row, place) => {
      const at = stand[list][place]
      if (at < 0) return []
      const typed = from[list].indexOf(place)
      const before = first[list][place]
      // Which row it is through all that was known. One that is not typed any more has no place.
      const one = typed >= 0 ? typed : before >= 0 ? `first ${before}` : `${list} ${place}`
      const much = equal(row, now[at]) ? 2 : alike(row, now[at], equal)
      return [{ at, typed, one, much, whole: within(row, now[at], equal) }]
    }),
  )
  // One that says all that is typed is that one, whoever wrote it.
  paired(draft, now, SAME, equal).forEach((at, typed) => {
    if (at >= 0) claims.push({ at, typed, one: typed, much: 2, whole: true })
  })
  const taken: (number | undefined)[] = now.map(() => undefined)
  const told = new Set<unknown>()
  claims.sort((a, b) => b.much - a.much)
  for (const { at, typed, one, whole } of claims) {
    if (taken[at] !== undefined) continue
    if (!told.has(one)) taken[at] = typed
    // As it was before it was given another name. Any other of its name is somebody else's.
    else if (whole) taken[at] = -1
    told.add(one)
  }
  return taken
}

/**
 * A row that was put in over the one of its address that is there `now`. A field that holds nothing
 * is none of what was put in, unless it held something `before`, as the row went out: it was
 * emptied since.
 */
function putOver(row: Row, now: Row, before: Row[], equal: Same): Row {
  const keys = new Set([row, ...before].flatMap((one) => Object.keys(one)))
  const put = [...keys].filter((key) =>
    holds(row[key])
      ? !within(row[key], now[key], equal)
      : before.some((one) => holds(one[key])) && holds(now[key]),
  )
  const next = { ...now, ...Object.fromEntries(put.map((key) => [key, row[key]])) }
  return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined))
}

/** Whether there is anything in a field. What is switched off is something: that was done as well. */
const holds = (value: unknown) =>
  value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length)

/**
 * A value as it is compared to tell rows apart: the server trims some, writes names small, and of a
 * list of words drops the empty ones and sorts the rest.
 */
const plain = (value: unknown) =>
  JSON.stringify(value, (_, inner) => {
    if (typeof inner === "string") return small(inner)
    if (!isWords(inner)) return inner
    return [...new Set(inner.map((word) => small(String(word))))].filter(Boolean).sort()
  })

/** A value as the server writes any: without blanks around a text, or empty words. */
const trimmed = (value: unknown) =>
  JSON.stringify(value, (_, inner) => {
    if (typeof inner === "string") return inner.trim()
    return isWords(inner) ? inner.filter((word) => String(word).trim()) : inner
  })

/** A word in small letters, and an IPv6 address in one of the many ways it can be written. */
function small(word: string) {
  const text = word.trim().toLowerCase()
  if (!text.includes(":")) return text
  const [address, ...range] = text.split("/")
  const bytes = parseAddress(address)
  return bytes ? [bytes.join("."), ...range].join("/") : text
}

/** A name as it is compared, or none where nothing was typed for it yet. */
const named = (name: unknown) =>
  String(name ?? "")
    .trim()
    .toLowerCase() || undefined

/**
 * The address of a row, where the server takes no second one that has it and the other could be
 * nothing else: a domain's host, where a mount is, the variable of a build secret, a backup or a
 * volume by what it is of. Only a host is the same in small letters. The name of a check, a task or a
 * rule is none, though there can be only one of it as well: two people gave it to two things, and the
 * form says that one of them has to have another.
 */
function addressOf({ hostname, target, variable, kind, resourceKind, resourceId }: Row) {
  if (resourceId) return [kind, resourceKind, resourceId].join("/")
  return named(hostname) ?? (String(target ?? variable ?? "").trim() || undefined)
}

/**
 * What a row goes by: a check, a task or a rule its name, a published port the one inside, and any
 * other its address.
 */
const nameOf = (row: unknown) =>
  isRecord(row) ? (named(row.name ?? row.containerPort) ?? addressOf(row)) : undefined

/** Whether two values say the same, written as they may be. */
const agree = (a: unknown, b: unknown, equal: Same) => equal(a, b) || plain(a) === plain(b)

/** Whether another value says all that this one does. */
const within = (one: unknown, other: unknown, equal: Same): boolean =>
  agree(one, other, equal) ||
  (isRecord(one) &&
    isRecord(other) &&
    Object.keys(one).every((key) => within(one[key], other[key], equal)))

/** How much of two rows is the same, from 0 to 1. */
function alike(a: unknown, b: unknown, equal: Same): number {
  if (!isRecord(a) || !isRecord(b)) return plain(a) === plain(b) ? 1 : 0
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  return keys.filter((key) => agree(a[key], b[key], equal)).length / (keys.length || 1)
}

/** How two rows are told to be one: by how much of them has to be the same, or by their name. */
type Pairing = { more: number; byName?: boolean; rest?: boolean; put?: Row[] }
/** They say the same. */
const SAME: Pairing = { more: 2 }
/** Somebody typed in the one, and it is the other. */
const EDITED: Pairing = { more: 0.49 }
/** The server wrote the one from the other. Those left over go by their order. */
const ANY: Pairing = { more: 0, rest: true }
/** Nobody knows who wrote the other. One that was only just `put` in is not told by its name. */
const BY_NAME: Pairing = { more: 0.49, byName: true }

/** For each of `rows` its place in the list as it is `now`, edited and sorted as it may be, or -1. */
export const sameRows = (rows: unknown[], now: unknown[]) => paired(rows, now, ANY, same)

/**
 * For each of `rows` the place in `among` of the one it is, or -1. First those that say the same,
 * then those of one name, then the most alike of which enough is the same. Where the `rest` are as
 * many as there are of the others, each of them is one.
 */
function paired(
  rows: unknown[],
  among: unknown[],
  { more, byName, rest, put }: Pairing,
  equal: Same,
): number[] {
  const likeness = (row: unknown, other: unknown) => {
    if (equal(row, other)) return 3
    if (put?.includes(row as Row))
      return within(row, other, equal) && addressOf(row as Row) === addressOf(other as Row) ? 2 : 0
    const much = alike(row, other, equal)
    const [name, others] = [nameOf(row), nameOf(other)]
    if (name && name === others) return 1 + much
    return byName && (name || others) ? 0 : much
  }
  const found = rows.map(() => -1)
  const pairs = rows
    .flatMap((row, place) =>
      among.map((other, at) => ({ place, at, likeness: likeness(row, other) })),
    )
    .filter(({ likeness }) => likeness > more)
    .sort((a, b) => b.likeness - a.likeness || Math.abs(a.place - a.at) - Math.abs(b.place - b.at))
  for (const { place, at } of pairs) if (found[place] < 0 && !found.includes(at)) found[place] = at
  if (!rest || rows.length !== among.length) return found
  const over = among.map((_, at) => at).filter((at) => !found.includes(at))
  return found.map((at) => (at < 0 ? over.shift()! : at))
}
