/**
 * A JSON merge patch (RFC 7396) that turns every one of `bases` into
 * `target`: applied to whichever of them the server holds, it gives `target`.
 * A page that cannot tell which of several arrangements landed (the last one
 * it knows was kept, and the ones sent since) sends one patch good for all of
 * them, carrying only what differs from some.
 *
 * `undefined` among the bases is a part never written; `undefined` back is
 * nothing to change. The values are JSON as it reads back (no `undefined`
 * members, no `null`, which a merge patch cannot set). An object emptied of
 * members a base holds is removed rather than emptied member by member, since
 * the map reads a missing record as an empty one, and a thousand nulls would
 * not fit where the patch is sent.
 */
export function mergePatchFrom(bases: readonly unknown[], target: unknown): unknown {
  if (bases.every((base) => same(base, target))) return undefined
  if (!isObject(target)) return target
  const names = Object.keys(target)
  const objects = bases.filter(isObject)
  if (names.length === 0) {
    return objects.some((one) => Object.keys(one).length > 0) ? null : {}
  }
  // A base that is no object here takes the patch as if it were an empty
  // one, so the patch must say the whole of the target.
  const whole = objects.length < bases.length
  const out: Record<string, unknown> = {}
  for (const name of new Set([...names, ...objects.flatMap((one) => Object.keys(one))])) {
    if (!(name in target)) {
      out[name] = null
      continue
    }
    const below: unknown[] = objects.map((one) => one[name])
    if (whole) below.push(undefined)
    const patch = mergePatchFrom(below, target[name])
    if (patch !== undefined) out[name] = patch
  }
  return out
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => same(v, b[i]))
    )
  }
  if (!isObject(a) || !isObject(b)) return false
  const names = Object.keys(a)
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => name in b && same(a[name], b[name]))
  )
}
