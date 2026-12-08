import { cleanPath, isWithin, parentOf } from "./media"

/**
 * One place the file manager is held inside when it is embedded — a
 * container's mount, say: the folder on this server it starts at and may not
 * leave, and what that folder is called where it is embedded (the path the
 * container sees, `/data`), which is the name the crumbs start from.
 */
export type ScopeRoot = { path: string; label: string }

/** Whether a folder is the place or inside it. */
export function inScope(path: string, root: string): boolean {
  return isWithin(cleanPath(path), cleanPath(root))
}

/** The folder above, or null at the place's own top: Up stops there. */
export function scopedParent(path: string, root: string): string | null {
  const here = cleanPath(path)
  if (here === cleanPath(root) || !inScope(here, root)) return null
  return parentOf(here)
}

/**
 * The crumbs of a folder inside the place: the place by its own name first,
 * then each folder below it. A folder outside the place has only the place.
 */
export function scopedCrumbs(path: string, root: ScopeRoot): { label: string; href: string }[] {
  const top = cleanPath(root.path)
  const crumbs = [{ label: root.label, href: top }]
  const here = cleanPath(path)
  if (here === top || !inScope(here, top)) return crumbs
  let acc = top === "/" ? "" : top
  for (const part of here.slice(acc.length).split("/").filter(Boolean)) {
    acc += `/${part}`
    crumbs.push({ label: part, href: acc })
  }
  return crumbs
}

/** A folder as the embed names it: the place's name with the rest of the path after it. */
export function scopedName(path: string, root: ScopeRoot): string {
  const top = cleanPath(root.path)
  const here = cleanPath(path)
  if (!inScope(here, top)) return here
  const rest = here.slice(top === "/" ? 0 : top.length)
  return rest ? root.label.replace(/\/+$/, "") + rest : root.label
}

export type ScopedTrail = { root: string | null; paths: string[]; index: number }

/** The embed's own Back and Forward: a folder visited drops whatever was ahead of it. */
export function visitScoped(trail: ScopedTrail, path: string): ScopedTrail {
  const next = cleanPath(path)
  if (trail.root === null || !inScope(next, trail.root)) return trail
  if (trail.paths[trail.index] === next) return trail
  const paths = [...trail.paths.slice(0, trail.index + 1), next].slice(-50)
  return { root: trail.root, paths, index: paths.length - 1 }
}

/** The trail for a place, fresh when the place changes. */
export function trailFor(trail: ScopedTrail, root: string | null): ScopedTrail {
  if (trail.root === root) return trail
  return { root, paths: root === null ? [] : [cleanPath(root)], index: 0 }
}
