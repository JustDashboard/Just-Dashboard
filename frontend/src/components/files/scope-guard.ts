"use client"

import { createContext, useCallback, useContext, useEffect, useMemo } from "react"
import { get } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { FileEntry, FileListing } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"
import { baseOf, cleanPath } from "./media"
import { inScope, leavesScope, linkLeadsTo, refusalOf, type ScopeRoot } from "./scope"

/**
 * The listing as the embedded manager may show it (`scope.ts`).
 *
 * The place's own top is learnt as the server lists it, so a mount whose
 * source is a link is the place under both names (`settle`). A folder the
 * server listed outside the place — reached through a link inside it whose
 * way out only the listing showed — is not shown and not stayed in: its rows
 * would be this server's folders under the place's name, and every verb on
 * the folder (New, Upload, a paste, a drop) would write out there. The trail
 * steps back from it (`leave`) and says why, as a refused link does.
 */
export function useScopedListing(
  listing: PollState<FileListing>,
  place: ScopeRoot | null,
  path: string | null,
  settle?: (listed: string) => void,
  leave?: (path: string) => void,
): PollState<FileListing> {
  const listed = listing.data?.path
  const atTop = place !== null && path === cleanPath(place.path)
  useEffect(() => {
    if (atTop && listed) settle?.(listed)
  }, [atTop, listed, settle])
  // The top is the place whatever it is listed as: judged before it is learnt,
  // the first listing of a linked mount would read as leaving it.
  const outside =
    place !== null && path !== null && !atTop && listed !== undefined && !inScope(listed, place)
  const label = place?.label ?? ""
  useEffect(() => {
    if (!outside || path === null || listed === undefined) return
    const { title, description } = refusalOf(baseOf(path), { label }, listed)
    notify.warning(title, { description })
    leave?.(path)
  }, [outside, path, listed, label, leave])
  return useMemo(
    // Read as still loading for the moment before the step back lands.
    () => (outside ? { ...listing, data: undefined, error: undefined, loading: true } : listing),
    [outside, listing],
  )
}

/**
 * The place the embedded manager is held in, for what draws an entry deep
 * inside it — a thumbnail, the inspector, a row's download — and must not
 * read a link that leads out. Null on /files, where every link is followed.
 */
export type HeldPlace = {
  label: string
  leaves: (entry: FileEntry) => boolean
  /** Whether a path is the place or inside it: a rendered file's link or picture. */
  holds: (path: string) => boolean
}

export const HeldPlaceContext = createContext<HeldPlace | null>(null)

const NOWHERE = () => false

/** Whether an entry leads out of the place the manager is held in: never on /files. */
export function useLeavesPlace(): (entry: FileEntry) => boolean {
  return useContext(HeldPlaceContext)?.leaves ?? NOWHERE
}

/**
 * Whether the server finds a path inside the held place: `/files/stat` says
 * the path with every folder on the way followed, and of the last step whether
 * it is a link and where it ends. A path inside the place by its words may run
 * through a link in it that leads out (`nodes/hop/pic.png`, with `hop →
 * /srv/backups`), and the server reads it there. Anything the stat cannot say
 * does not stay.
 */
export async function staysIn(held: HeldPlace, path: string): Promise<boolean> {
  try {
    const found = await get<FileEntry>("/files/stat", { path })
    return held.holds(found.path) && !held.leaves(found)
  } catch {
    return false
  }
}

/** The held place's name, where a page says what an entry leads out of. */
export function useHeldPlace(): HeldPlace | null {
  return useContext(HeldPlaceContext)
}

/**
 * What keeps the embed's verbs inside its place: a link that leads outside is
 * not opened, viewed or edited, and takes no drop, because the server would
 * follow it on its own disk (`leavesScope`). Without a place every entry
 * passes.
 */
export function useScopeGuard(place: ScopeRoot | null, byPath: Map<string, FileEntry>) {
  const leaves = useCallback(
    (entry: FileEntry) => place !== null && leavesScope(entry, place),
    [place],
  )
  // Its own memo: a new listing is no reason to draw every thumbnail again.
  const label = place?.label ?? "here"
  const held = useMemo(
    () =>
      place === null ? null : { label, leaves, holds: (path: string) => inScope(path, place) },
    [place, label, leaves],
  )
  return useMemo(() => {
    const refuse = (entry: FileEntry) => {
      const { title, description } = refusalOf(
        entry.name,
        { label },
        linkLeadsTo(entry),
        entry.linkTarget,
      )
      notify.warning(title, { description })
    }
    /** Runs `go` for an entry that stays inside, and says why not for one that leaves. */
    const checked = (entry: FileEntry, go: () => void) => (leaves(entry) ? refuse(entry) : go())
    return {
      leaves,
      checked,
      /** For the context deep components read. */
      held,
      /**
       * The same, for a path. One the listing does not hold — a search's
       * hit in another folder — is asked about first.
       */
      at: (path: string, go: () => void) => {
        const entry = byPath.get(path)
        if (entry) return checked(entry, go)
        if (place === null) return go()
        void get<FileEntry>("/files/stat", { path }).then(
          (found) => checked(found, go),
          // Whatever the stat could not say, the opening says in its place.
          () => go(),
        )
      },
      /** Whether a drop may land in a folder: not in a link that leads out. */
      into: (dir: string) => {
        const entry = byPath.get(dir)
        if (!entry || !leaves(entry)) return true
        refuse(entry)
        return false
      },
    }
  }, [leaves, byPath, place, label, held])
}
