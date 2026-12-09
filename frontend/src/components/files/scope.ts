import type { FileEntry } from "@/lib/types"
import { cleanPath, isWithin, parentOf } from "./media"

/**
 * One place the file manager is held inside when it is embedded — a
 * container's mount, say: the folder on this server it starts at and may not
 * leave, and what that folder is called where it is embedded (the path the
 * container sees, `/data`), which is the name the crumbs start from.
 *
 * `real` is where the server says the place is, when that is not `path`: a
 * mount whose source is a link, or sits under one (`/var/lib/docker` moved
 * to another disk and linked back), is listed at the folder the link leads
 * to, and every row in it carries that path rather than the one Docker was
 * given. Both are the place.
 */
export type ScopeRoot = { path: string; label: string; real?: string }

/** A place as far as containment goes: its path, or the path and where it really is. */
type Place = string | { path: string; real?: string }

function topsOf(place: Place): string[] {
  if (typeof place === "string") return [cleanPath(place)]
  return place.real ? [cleanPath(place.path), cleanPath(place.real)] : [cleanPath(place.path)]
}

/** The place's top a folder is under — the deepest, when the two nest — or null outside it. */
function topOf(path: string, place: Place): string | null {
  const here = cleanPath(path)
  let best: string | null = null
  for (const top of topsOf(place)) {
    if (isWithin(here, top) && (best === null || top.length > best.length)) best = top
  }
  return best
}

/** Whether a folder is the place or inside it. */
export function inScope(path: string, place: Place): boolean {
  return topOf(path, place) !== null
}

/** The folder above, or null at the place's own top: Up stops there. */
export function scopedParent(path: string, place: Place): string | null {
  const here = cleanPath(path)
  const top = topOf(here, place)
  if (top === null || here === top) return null
  return parentOf(here)
}

/**
 * The crumbs of a folder inside the place: the place by its own name first,
 * then each folder below it. A folder outside the place has only the place.
 */
export function scopedCrumbs(path: string, root: ScopeRoot): { label: string; href: string }[] {
  const crumbs = [{ label: root.label, href: cleanPath(root.path) }]
  const here = cleanPath(path)
  const top = topOf(here, root)
  if (top === null || here === top) return crumbs
  let acc = top === "/" ? "" : top
  for (const part of here.slice(acc.length).split("/").filter(Boolean)) {
    acc += `/${part}`
    crumbs.push({ label: part, href: acc })
  }
  return crumbs
}

/** A folder as the embed names it: the place's name with the rest of the path after it. */
export function scopedName(path: string, root: ScopeRoot): string {
  const here = cleanPath(path)
  const top = topOf(here, root)
  if (top === null) return here
  const rest = here.slice(top === "/" ? 0 : top.length)
  return rest ? root.label.replace(/\/+$/, "") + rest : root.label
}

/** `.` and `..` taken out of an absolute path, as the kernel walks it (links aside). */
function walked(path: string): string {
  const parts: string[] = []
  for (const part of path.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `/${parts.join("/")}`
}

/**
 * Where a link leads, read from its target as the server would follow it:
 * an absolute target from the server's own root, a relative one from the
 * link's folder. Null for an entry that is not a link.
 */
export function linkLeadsTo(entry: Pick<FileEntry, "path" | "isSymlink" | "linkTarget">) {
  if (!entry.isSymlink || !entry.linkTarget) return null
  const target = entry.linkTarget
  return walked(target.startsWith("/") ? target : `${parentOf(entry.path)}/${target}`)
}

/**
 * Whether opening an entry would leave the place: a link whose target lies
 * outside it. The server follows a link on its own disk, so `/data/current →
 * /data/releases/3` in a volume leads to this server's `/data`, not to the
 * container's: a different folder, or none.
 */
export function leavesScope(
  entry: Pick<FileEntry, "path" | "isSymlink" | "linkTarget">,
  place: Place,
): boolean {
  const target = linkLeadsTo(entry)
  return target !== null && !inScope(target, place)
}

/** A folder the server listed outside the place, reached through a link inside it. */
export class ScopeExit extends Error {
  constructor(readonly place: string) {
    super(`This link leads out of ${place}`)
    this.name = "ScopeExit"
  }
}

export type ScopedTrail = { root: string | null; real?: string; paths: string[]; index: number }

/** The embed's own Back and Forward: a folder visited drops whatever was ahead of it. */
export function visitScoped(trail: ScopedTrail, path: string): ScopedTrail {
  const next = cleanPath(path)
  if (trail.root === null || !inScope(next, { path: trail.root, real: trail.real })) return trail
  if (trail.paths[trail.index] === next) return trail
  const paths = [...trail.paths.slice(0, trail.index + 1), next].slice(-50)
  return { ...trail, paths, index: paths.length - 1 }
}

/**
 * What the server listed the place's own top as: where it really is, kept
 * for the trail's life so the folders inside it, listed under that path, are
 * the place too. Learnt once; a top listed under its own path changes nothing.
 */
export function settleScoped(trail: ScopedTrail, listed: string): ScopedTrail {
  if (trail.root === null || trail.real !== undefined) return trail
  const real = cleanPath(listed)
  return real === cleanPath(trail.root) ? trail : { ...trail, real }
}

/** The trail for a place, fresh when the place changes. */
export function trailFor(trail: ScopedTrail, root: string | null): ScopedTrail {
  if (trail.root === root) return trail
  return { root, paths: root === null ? [] : [cleanPath(root)], index: 0 }
}
