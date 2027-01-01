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

/** What a value says, in so many words. A form that knows more of its fields has its own. */
type Says = (value: unknown) => string | undefined
type Row = Record<string, unknown>

const words: Says = (value) => JSON.stringify(value)
const same = (a: unknown, b: unknown) => Object.is(a, b) || words(a) === words(b)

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

/** How the values of one merge are compared. */
type Ways = {
  says: Says
  /** Whether two say the same. */
  equal: (a: unknown, b: unknown) => boolean
  /** Whether they do, written as they may be. `key` is the field they are of. */
  agree: (a: unknown, b: unknown, key?: string) => boolean
  /** The groups somebody else put in where one was put in here, which stays. */
  theirs: Set<unknown>
}

/** Each value is asked once what it says: a row is held against every other, and that several times. */
function waysOf(says: Says): Ways {
  const once = (ask: (value: unknown, key: string) => string | undefined) => {
    const told = new Map<string, Map<unknown, string | undefined>>()
    return (value: unknown, key = "") => {
      const asked = told.get(key) ?? new Map<unknown, string | undefined>()
      if (!asked.size) told.set(key, asked)
      if (!asked.has(value)) asked.set(value, ask(value, key))
      return asked.get(value)
    }
  }
  const [one, any] = [once(says), once(plain)]
  const equal = (a: unknown, b: unknown) => Object.is(a, b) || one(a) === one(b)
  const agree = (a: unknown, b: unknown, key?: string) => equal(a, b) || any(a, key) === any(b, key)
  return { says: one, equal, agree, theirs: new Set() }
}

/**
 * A draft that is held whole, once it was saved as `sent`: what is saved by now in its place, and
 * over that what was typed while the save was on its way. Each field of an object is looked at by
 * itself, and so is each row of a list; anything else was typed in since or it was not.
 *
 * It is for the answer to the save and for nothing that is read: the server wrote these rows from
 * those, so each of them is there, whatever it says by now.
 */
export const afterSave = <T>(draft: T, sent: T, saved: T, says: Says = words): T =>
  answered(draft, sent, saved, waysOf(says)) as T

/** The same for one value of it. */
function answered(draft: unknown, sent: unknown, saved: unknown, ways: Ways): unknown {
  if (ways.equal(draft, sent)) return saved
  if (isRecord(draft) && isRecord(sent) && isRecord(saved))
    return eachField([draft, sent, saved], (key) =>
      answered(draft[key], sent[key], saved[key], ways),
    )
  const rows = rowsOf(saved, draft, sent)
  if (!rows) return draft
  const [now, typed, went] = rows
  const row = (one: Row, [was]: Row[], is: Row) => answered(one, was, is, ways) as Row
  const stand = [paired(went, now, ANY, ways)]
  return rowsOver(typed, [went], now, stand, traced([went, typed], ways), row, ways)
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
 * gone without a word. Only a row that went out and was taken out again is shown once more where
 * it says something else by now: it may as well be one that somebody else put in.
 */
export const carried = <T>(draft: T, on: T, now: T, sent: T[] = [], says: Says = words): T =>
  merged(draft, [on, ...sent], now, waysOf(says)) as T

/** What somebody typed and has not saved, and what was saved when they did. */
export type Draft<T> = {
  /** With `PUT` in the place of a group that was put in here as well as by somebody else. */
  on: T
  value: T
  /** What went out of it and was never answered, the last one last. It may have been saved. */
  sent?: T[]
}

/** Says of a group in `on` that the one in the draft was not made from what is there. */
const PUT = "put in here"

const marked = (value: unknown, theirs: Set<unknown>): unknown => {
  if (theirs.has(value)) return PUT
  if (Array.isArray(value)) return value.map((one) => marked(one, theirs))
  return isRecord(value) ? eachField([value], (key) => marked(value[key], theirs)) : value
}

/**
 * A draft over what is saved `now`, which is what it stands on from then on. `heard` says whether
 * that was read since the last of what was sent. Before that it says nothing of how it ended, and
 * that is still to be held against what is read next.
 */
export function moved<T>(draft: Draft<T>, now: T, heard: boolean, says: Says = words): Draft<T> {
  const { on, value, sent = [] } = draft
  if (says(on) === says(now)) return draft
  const ways = waysOf(says)
  const typed = merged(value, [on, ...sent], now, ways) as T
  const base = ways.theirs.size ? (marked(now, ways.theirs) as T) : now
  // Nothing has moved but a group of theirs that gives way to the one here, as it did before.
  if (says(on) === says(base)) return draft
  const next = { on: base, value: typed }
  if (heard || !sent.length) return next
  // What went out says what it did also where that is what was there, if it was typed in since.
  const open = sent.map((one, at) => carried(one, on, now, [...sent.slice(0, at), value], says))
  return { ...next, sent: open }
}

/**
 * What was `sent` and never answered, once a save is that wrote only some of the fields: what was
 * saved (`on`) is saved as `now`. A field that says the same in both may not have been written, and
 * nobody knows more of it than before.
 */
export function stillOpen<T>(sent: T[], on: T, now: T, says: Says = words): T[] {
  const was = on as Row
  const wrote = Object.entries(now as Row).filter(([key, value]) => says(value) !== says(was[key]))
  return sent
    .map((one): T => ({ ...one, ...Object.fromEntries(wrote) }))
    .filter((one) => says(one) !== says(now))
}

/**
 * The same for one value of it, which is that of the field `key`. `known` is what it said when it
 * was begun, and as it went out.
 */
function merged(draft: unknown, known: unknown[], now: unknown, ways: Ways, key = ""): unknown {
  const { equal } = ways
  const [on, ...sent] = known
  const went = sent.some((one) => equal(one, draft))
  if (went && written(draft, key) === written(now, key)) return now
  if (equal(on, now)) return draft
  if (equal(draft, now)) return now
  if (isRecord(draft) && isRecord(now)) {
    // One that was put in here is one value, and not half of what somebody else put in: a sign-in
    // would let in whom neither of them did. It is that one where it says what went out, and only to
    // a name the server puts something, the hash of its password.
    const stored = (one: unknown) =>
      isRecord(one) && (key === "protection" ? within(one, now, ways) : ways.agree(one, now, key))
    if (!APART.has(key) && !known.every(isRecord) && !known.some(stored)) {
      ways.theirs.add(now)
      return draft
    }
    // Where there was none, none of its fields said anything.
    const was = known.map((one) => (isRecord(one) ? one : {}))
    return eachField([draft, ...was, now], (field) =>
      merged(
        draft[field],
        was.map((one) => one[field]),
        now[field],
        ways,
        field,
      ),
    )
  }
  const entries = key === LINE ? undefined : entriesOf([now, draft, ...known])
  if (entries) return entriesOver(entries)
  const rows = rowsOf(now, draft, ...known)
  if (rows) {
    const [is, typed, ...were] = rows
    const back = traced([...were, typed], ways)
    const stand = were.map((one, list) => {
      // One that was only just put in is not told by its name. Nobody knows who wrote those now.
      const put = new Set(one.filter((_, place) => back[list][0][place] < 0))
      return paired(one, is, { ...BY_NAME, put }, ways)
    })
    const row = (one: Row, was: Row[], other: Row) => merged(one, was, other, ways) as Row
    return rowsOver(typed, were, is, stand, back, row, ways)
  }
  return known.every((one) => equal(one, draft)) ? now : draft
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
): { [K in keyof T]: Words } | undefined {
  const given = lists.map((list) => list ?? [])
  return given.every(isWords) ? (given as { [K in keyof T]: Words }) : undefined
}

type Words = (string | number)[]

const isWords = (list: unknown): list is Words =>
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
function entriesOver([now, draft, ...known]: [Words, Words, ...Words[]]): Words {
  const all = [...new Set(known.flat())]
  const gone = all.filter((entry) => !now.includes(entry))
  const as = gone.map(small)
  const was = now.map((entry) =>
    all.includes(entry) ? [entry] : gone.filter((_, at) => as[at] === small(entry)),
  )
  const rewritten = was.flat()
  const left = [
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
  // Two who each took out what the other left. None at all is another thing, which neither of them
  // said: an empty list of who may come in lets in everybody.
  return left.length || !now.length ? left : draft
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
 * put in is over that then (`putOver`). `back` says where each row was before (`traced`).
 */
function rowsOver(
  draft: Row[],
  known: Row[][],
  now: Row[],
  stand: number[][],
  back: number[][][],
  over: (row: Row, was: Row[], now: Row) => Row,
  ways: Ways,
): Row[] {
  const from = back[known.length].slice(0, -1)
  const taken = owners(draft, known, now, stand, back, ways)
  const rows = draft.flatMap((row, place) => {
    const was = known.map((rows, list): Row | undefined => rows[from[list][place]])
    const to = taken.indexOf(place)
    if (to >= 0) {
      // Where it was not there, none of its fields said anything. Nor did they under the name it
      // was given here, where the one that is there has that: it may be one that was put in.
      const mine = was.map((one) => one && nameOf(one) === nameOf(row))
      const given = nameOf(row) === nameOf(now[to])
      if (given && !mine.includes(true)) {
        // Another that had it was taken out here, and all that it said with it.
        const had = known.map((rows) => rows.find((one) => nameOf(one) === nameOf(row)))
        return [{ at: to, row: putOver(row, now[to], [...was, ...had].filter(isRecord), ways) }]
      }
      const fields = was.map((one) => one ?? {})
      const other = given && mine.includes(false)
      return [{ at: to, row: over(row, other ? [...fields, {}] : fields, now[to]) }]
    }
    // One that was there all along is gone, unless it was typed in since.
    if (was.every((one) => one && ways.equal(row, one))) return []
    const at = now.findIndex(
      (other, at) =>
        taken[at] === undefined && addressOf(other) === undefined && within(row, other, ways),
    )
    if (at < 0) return [{ at: now.length, row }]
    taken[at] = place
    return [{ at, row: putOver(row, now[at], was.filter(isRecord), ways) }]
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
 * For each of the `lists`, the last one last, where its rows are in each of those before it and in
 * itself. A row is followed from one to the one before, as less was done to it in between: after
 * two edits it may be more like another. One that was taken out on the way and put in again is
 * found by its name.
 */
function traced(lists: Row[][], ways: Ways): number[][][] {
  const steps = lists.map((rows, list) =>
    list > 0 ? paired(rows, lists[list - 1], EDITED, ways) : [],
  )
  return lists.map((rows, list) => {
    const places = lists.slice(0, list + 1).map(() => rows.map((_, place) => place))
    for (let before = list - 1; before >= 0; before--) {
      const found = places[before + 1].map((place) => steps[before + 1][place] ?? -1)
      const named = found.includes(-1) ? paired(rows, lists[before], BY_NAME, ways) : found
      places[before] = found.map((at, place) =>
        at >= 0 || found.includes(named[place]) ? at : named[place],
      )
    }
    return places
  })
}

/**
 * For each row that is there `now` the place in the draft of the one it is, -1 where that was taken
 * out here, and nothing where it is somebody else's. Where a row of the draft could be two of them,
 * as one that was given another name, it is the one of its address, or else the one that says most of
 * what was known of it.
 */
function owners(
  draft: Row[],
  known: Row[][],
  now: Row[],
  stand: number[][],
  back: number[][][],
  ways: Ways,
): (number | undefined)[] {
  const claims = known.flatMap((rows, list) =>
    rows.flatMap((row, place) => {
      const at = stand[list][place]
      if (at < 0) return []
      const typed = back[known.length][list].indexOf(place)
      const before = back[list][0][place]
      // Which row it is through all that was known. One that is not typed any more has no place.
      const one = typed >= 0 ? typed : before >= 0 ? `first ${before}` : `${list} ${place}`
      const [much, whole] = [alike(row, now[at], ways), within(row, now[at], ways)]
      // Where the name it was given here never went out, nobody has put in another under the old.
      const renamed = typed >= 0 && nameOf(row) !== nameOf(draft[typed])
      const gone = whole || (renamed && list === known.length - 1)
      return [{ at, typed, one, much, gone }]
    }),
  )
  // One that says all that is typed is that one, whoever wrote it.
  paired(draft, now, SAME, ways).forEach((at, typed) => {
    if (at >= 0) claims.push({ at, typed, one: typed, much: 1, gone: true })
  })
  const addresses = now.map(addressOf)
  draft.forEach((row, typed) => {
    const address = addressOf(row)
    const at = address === undefined ? -1 : addresses.indexOf(address)
    if (at >= 0) claims.push({ at, typed, one: typed, much: 2, gone: true })
  })
  const taken: (number | undefined)[] = now.map(() => undefined)
  const told = new Set<unknown>()
  claims.sort((a, b) => b.much - a.much)
  for (const { at, typed, one, gone } of claims) {
    if (taken[at] !== undefined) continue
    if (!told.has(one)) taken[at] = typed
    // As it was before it was given another name. Any other of its name is somebody else's.
    else if (gone) taken[at] = -1
    told.add(one)
  }
  return taken
}

/**
 * A row that was put in over the one of its address that is there `now`. A field that holds nothing
 * is none of what was put in, unless it held something `before`, as the row went out: it was
 * emptied since.
 */
function putOver(row: Row, now: Row, before: Row[], ways: Ways): Row {
  return eachField([now, row, ...before], (key) => {
    const [typed, is, was] = [row[key], now[key], before.map((one) => one[key])]
    if (!holds(typed)) return was.some(holds) && holds(is) ? typed : is
    if (!within(typed, is, ways, key)) {
      if (isRecord(typed) && isRecord(is) && !APART.has(key)) ways.theirs.add(is)
      return typed
    }
    return isRecord(typed) && isRecord(is) ? putOver(typed, is, was.filter(isRecord), ways) : is
  })
}

/** Whether there is anything in a field. What is switched off is something: that was done as well. */
const holds = (value: unknown) =>
  value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length)

/** The field that is a list of words and one value: half of each would be another command. */
const LINE = "command"
/** The groups of which each field is a thing of its own: what a check or a rule is set to. */
const APART = new Set(["config", "match"])
/** The fields of which the server writes what was typed in small letters. */
const SMALL = new Set(["hostname", "redirectTo"])

/**
 * A value as the server writes any, which is that of the field `of`: without blanks around a text,
 * or empty words.
 */
const written = (value: unknown, of = "", sorted = (list: string[]) => list) =>
  JSON.stringify(value, (key, inner) => {
    const field = key || of
    if (typeof inner === "string") return SMALL.has(field) ? small(inner) : inner.trim()
    if (!isWords(inner)) return inner
    const list = inner.map((entry) => String(entry).trim()).filter(Boolean)
    return field === LINE ? list : sorted(list)
  })

/** As it is compared to tell rows apart: of a list of words the server drops some and sorts the rest. */
const plain = (value: unknown, of?: string) =>
  written(value, of, (list) => [...new Set(list.map(small))].sort())

/** A word in small letters, and an IPv6 address in one of the many ways it can be written. */
function small(word: string | number) {
  const text = String(word).trim().toLowerCase()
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

/** Whether another value says all that this one does. */
const within = (one: unknown, other: unknown, ways: Ways, key = ""): boolean =>
  ways.agree(one, other, key) ||
  (isRecord(one) &&
    isRecord(other) &&
    Object.keys(one).every((field) => within(one[field], other[field], ways, field)))

/** How much of two rows is the same, from 0 to 1. */
function alike(a: unknown, b: unknown, { agree }: Ways): number {
  if (!isRecord(a) || !isRecord(b)) return agree(a, b) ? 1 : 0
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  return keys.filter((key) => agree(a[key], b[key], key)).length / (keys.length || 1)
}

/** How two rows are told to be one: by how much of them has to be the same, or by their name. */
type Pairing = { more: number; byName?: boolean; rest?: boolean; put?: Set<unknown> }
/** They say the same. */
const SAME: Pairing = { more: 2 }
/** Somebody typed in the one, and it is the other. */
const EDITED: Pairing = { more: 0.49 }
/** The server wrote the one from the other. Those left over go by their order. */
const ANY: Pairing = { more: 0, rest: true }
/** Nobody knows who wrote the other. One that was only just `put` in is not told by its name. */
const BY_NAME: Pairing = { more: 0.49, byName: true }

/** For each of `rows` its place in the list as it is `now`, edited and sorted as it may be, or -1. */
export const sameRows = (rows: unknown[], now: unknown[]) => paired(rows, now, ANY, waysOf(words))

/**
 * For each of `rows` the place in `among` of the one it is, or -1. First those that say the same,
 * then those of one name, then the most alike of which enough is the same. Where the `rest` are as
 * many as there are of the others, each of them is one.
 */
function paired(
  rows: unknown[],
  among: unknown[],
  { more, byName, rest, put }: Pairing,
  ways: Ways,
): number[] {
  const found = rows.map(() => -1)
  const used = among.map(() => false)
  const pair = (likeness: (place: number, at: number) => number) => {
    const places = [...found.keys()].filter((place) => found[place] < 0)
    const left = [...used.keys()].filter((at) => !used[at])
    const pairs = places
      .flatMap((place) => left.map((at) => ({ place, at, much: likeness(place, at) })))
      .filter(({ much }) => much > more)
      .sort((a, b) => b.much - a.much || Math.abs(a.place - a.at) - Math.abs(b.place - b.at))
    for (const { place, at } of pairs)
      if (found[place] < 0 && !used[at]) [found[place], used[at]] = [at, true]
  }
  // These first and by themselves. They are nearly all of a long list, and quickly told.
  const [says, others] = [rows.map((row) => ways.says(row)), among.map((row) => ways.says(row))]
  pair((place, at) => (says[place] === others[at] ? 3 : 0))
  if (more >= 2) return found
  const [names, theirs] = [rows.map(nameOf), among.map(nameOf)]
  pair((place, at) => {
    const [row, other] = [rows[place], among[at]]
    if (put?.has(row))
      return within(row, other, ways) && addressOf(row as Row) === addressOf(other as Row) ? 2 : 0
    const [name, its] = [names[place], theirs[at]]
    if (name && name === its) return 1 + alike(row, other, ways)
    return byName && (name || its) ? 0 : alike(row, other, ways)
  })
  if (!rest || rows.length !== among.length) return found
  const over = [...used.keys()].filter((at) => !used[at])
  return found.map((at) => (at < 0 ? over.shift()! : at))
}
