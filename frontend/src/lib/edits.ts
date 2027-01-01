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
    return eachField(draft, sent, saved, (key) => over(draft[key], sent[key], saved[key])) as T
  const rows = rowsOf(draft, sent, saved)
  return rows ? (rowsOver(rows, paired(rows[1], rows[2], ANY, equal), over, equal) as T) : draft
}

/**
 * A draft over what is saved `now`, where it was typed over what was saved then (`on`): what was
 * typed stays, and the rest of it is new. It may have been somebody else who changed it, so a row
 * of a list is only the one it was while it still goes by the same name. What was typed in one
 * that is gone is a row of its own, and never ends up in the one that is there instead.
 *
 * It may also have been this tab: `sent` is what went out of it without a word of whether it was
 * saved, the last one last. Where what is saved now is nearer to one of those than to `on`, the
 * draft is over that one. Otherwise a row that was added would be added once more. Such a row is
 * only there where one says all that it does: one that has but its name may be somebody else's.
 * A list of words is over none of them as a whole: each word tells by itself.
 */
export function carried<T>(
  draft: T,
  on: T,
  now: T,
  sent: T[] = [],
  equal: Same = same,
  words = false,
): T {
  if (equal(on, now)) return draft
  if (equal(draft, now)) return now
  if (isRecord(draft) && isRecord(on) && isRecord(now)) {
    const went = (sent as unknown[]).filter(isRecord)
    const over = (key: string) => {
      const before = went.map((one) => one[key])
      // A command is a list of its words, and one value: half of each would be neither.
      return carried(draft[key], on[key], now[key], before, equal, key === "command")
    }
    return eachField(draft, on, now, over) as T
  }
  const lists = words ? undefined : entriesOf([now, draft, on, ...sent])
  if (lists) return entriesOver(lists) as T
  const far = (one: T) => (words ? off(one, now, equal, one === on) : apart(one, now, on, equal))
  const base = sent.reduceRight((near, one) => (far(one) < far(near) ? one : near), on)
  if (equal(draft, base)) return now
  const over = <V>(typed: V, was: V, is: V) => carried(typed, was, is, [], equal)
  const rows = rowsOf(draft, base, now)
  const went = (sent as unknown[]).flat().filter(isRecord)
  return rows ? (rowsOver(rows, there(rows[1], rows[2], on, equal), over, equal, went) as T) : draft
}

/**
 * For each row of what was saved `on`, or of what went out over that, its place in what is there
 * now. Nobody knows who wrote the rows that are.
 */
function there(rows: Row[], now: Row[], on: unknown, equal: Same): number[] {
  const before = paired(rows, Array.isArray(on) ? on : [], EDITED, equal)
  const put = rows.filter((_, place) => before[place] < 0)
  return paired(rows, now, { ...BY_NAME, put }, equal)
}

/**
 * How far a value is from what is saved now: not at all, or hardly where it is only written
 * otherwise, or where the server has put something to it, such as the hash of a password. Somebody
 * may have changed no more than that, such as the order of a command's words. What was `read` is as
 * the server writes it, and would say the very same were it still there: it is the further of two.
 */
const off = (one: unknown, now: unknown, equal: Same, read: boolean): number =>
  equal(one, now) ? 0 : within(one, now, equal) ? (read ? 0.0015 : 0.001) : 1

/** The same of two lists of rows, field by field. */
function apart(one: unknown, now: unknown, on: unknown, equal: Same): number {
  const lists = rowsOf(one, now)
  const read = one === on
  if (!lists) return off(one, now, equal, read)
  const [rows, others] = lists
  const is = there(rows, others, on, equal)
  const fields = (row: Row, other: Row = {}) =>
    [...new Set([...Object.keys(row), ...Object.keys(other)])].map((key) =>
      off(row[key], other[key], equal, read),
    )
  const gone = others.filter((_, at) => !is.includes(at))
  return [
    ...rows.flatMap((row, place) => fields(row, others[is[place]])),
    ...gone.flatMap((row) => fields(row)),
  ].reduce((sum, far) => sum + far, 0)
}

/** An object made field by field, without those that are nothing. */
function eachField(draft: Row, was: Row, now: Row, field: (key: string) => unknown): Row {
  const keys = new Set([...Object.keys(draft), ...Object.keys(was), ...Object.keys(now)])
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
function rowsOf<T extends unknown[]>(...lists: T): { [K in keyof T]: Row[] } | undefined {
  const given = lists.map((list) => list ?? [])
  const rows = given.every((list) => Array.isArray(list) && list.every(isRecord))
  return rows && given.some((list) => (list as Row[]).length > 0)
    ? (given as { [K in keyof T]: Row[] })
    : undefined
}

/**
 * The rows of a list. The server may have sorted them, and somebody may have taken one out or put
 * one in meanwhile, so a row is found by what it says and not by its place: what was typed in one
 * must never end up in another. `is` says for each row that `was` there which of those `now` it is.
 *
 * One that was put in is another than one somebody else put in, whatever their names: many begin
 * with the same. They are one where the other says all that it does, or has its address. What was
 * put in is over that then (`putOver`). `went` are the rows of whatever went out since.
 */
function rowsOver(
  [draft, was, now]: [Row[], Row[], Row[]],
  is: number[],
  over: (row: Row, was: Row, now: Row) => Row,
  equal: Same,
  went: Row[] = [],
): Row[] {
  const from = paired(draft, was, EDITED, equal)
  const taken = [...is]
  const rows = draft.flatMap((row, place) => {
    const stood = was[from[place]]
    const to = stood ? is[from[place]] : -1
    if (to >= 0) return [{ at: to, row: over(row, stood, now[to]) }]
    // One the save itself dropped is gone, unless it was typed in since.
    if (stood && equal(row, stood)) return []
    const address = addressOf(row)
    const at = now.findIndex(
      (other, at) =>
        !taken.includes(at) &&
        addressOf(other) === address &&
        (address !== undefined || within(row, other, equal)),
    )
    if (at < 0) return [{ at: now.length, row }]
    taken.push(at)
    const before = went.filter((one) => address !== undefined && addressOf(one) === address)
    return [{ at, row: putOver(row, now[at], before, equal) }]
  })
  const added = now.flatMap((row, at) => (taken.includes(at) ? [] : [{ at, row }]))
  // In the order the server gave them, where nobody has moved one since. New ones come last.
  const order = from.map((before) => (before < 0 ? was.length : before))
  const moved = order.some((before, place) => place > 0 && before < order[place - 1])
  const all = [...rows, ...added]
  return (moved ? all : all.sort((a, b) => a.at - b.at)).map(({ row }) => row)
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
