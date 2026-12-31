"use client"

import { useBelow } from "@/lib/breakpoints"

/**
 * What a settings section currently is, and whether it holds an edit, for its
 * `SettingSection`. On a phone a title leaves no room beside it for "Unsaved
 * changes", which then landed on a row of its own and moved the field being
 * typed in down 26px. The line under the title has that room and is there in
 * every state, so there the status stands at its end.
 */
export function useSectionHead(
  state: React.ReactNode,
  status: React.ReactNode,
): { state: React.ReactNode; status?: React.ReactNode } {
  const phone = useBelow("sm")
  if (!phone || !state || !status) return { state, status }
  return {
    state: (
      <span className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="min-w-0">{state}</span>
        {status}
      </span>
    ),
  }
}
