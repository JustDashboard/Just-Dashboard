"use client"

import { useCallback, useEffect, useMemo } from "react"
import { notify } from "@/lib/toast"
import type { FileEntry, FileListing } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"
import { cleanPath } from "./media"
import { inScope, leavesScope, ScopeExit, type ScopeRoot } from "./scope"

/**
 * The listing as the embedded manager may show it (`scope.ts`).
 *
 * The place's own top is learnt as the server lists it, so a mount whose
 * source is a link is the place under both names (`settle`). A folder the
 * server listed outside the place — reached through a link inside it — is not
 * shown: its rows would be this server's folders under the place's name, and
 * every verb on them would act out there. It reads as a refusal instead.
 */
export function useScopedListing(
  listing: PollState<FileListing>,
  place: ScopeRoot | null,
  path: string | null,
  settle?: (listed: string) => void,
): PollState<FileListing> {
  const listed = listing.data?.path
  const atTop = place !== null && path === cleanPath(place.path)
  useEffect(() => {
    if (atTop && listed) settle?.(listed)
  }, [atTop, listed, settle])
  // The top is the place whatever it is listed as: judged before it is learnt,
  // the first listing of a linked mount would read as leaving it.
  const outside = place !== null && !atTop && listed !== undefined && !inScope(listed, place)
  const label = place?.label ?? ""
  return useMemo(
    () =>
      outside
        ? { ...listing, data: undefined, loading: false, error: new ScopeExit(label) }
        : listing,
    [outside, listing, label],
  )
}

/**
 * What keeps the embed's verbs inside its place: a link whose target lies
 * outside is not opened, viewed or edited, and takes no drop, because the
 * server would follow it on its own disk (`leavesScope`). Without a place
 * every entry passes.
 */
export function useScopeGuard(place: ScopeRoot | null, byPath: Map<string, FileEntry>) {
  const leaves = useCallback(
    (entry: FileEntry) => place !== null && leavesScope(entry, place),
    [place],
  )
  return useMemo(() => {
    const refuse = (entry: FileEntry) =>
      notify.warning(`${entry.name} leads out of ${place?.label ?? "here"}`, {
        description: "A link is followed on this server. Open in Files follows it there.",
      })
    /** Runs `go` for an entry that stays inside, and says why not for one that leaves. */
    const checked = (entry: FileEntry, go: () => void) => (leaves(entry) ? refuse(entry) : go())
    return {
      leaves,
      checked,
      /** The same, for a path the listing holds. */
      at: (path: string, go: () => void) => {
        const entry = byPath.get(path)
        return entry ? checked(entry, go) : go()
      },
      /** Whether a drop may land in a folder: not in a link that leads out. */
      into: (dir: string) => {
        const entry = byPath.get(dir)
        if (!entry || !leaves(entry)) return true
        refuse(entry)
        return false
      },
    }
  }, [leaves, byPath, place?.label])
}
