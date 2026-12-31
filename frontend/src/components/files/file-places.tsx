"use client"

import { FolderColourProvider } from "@/components/folder-colours"
import { get } from "@/lib/api"
import type { FilePlaces } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"

// Files refreshes this same read after a bookmark, colour or path changes.
// A trip through unrelated pages need not read the host's folders again.
export function useFilePlaces() {
  return usePoll((signal) => get<FilePlaces>("/files/places", undefined, signal), 0, [], {
    key: "/files/places",
  })
}

export function SavedFolderColours({ children }: { children: React.ReactNode }) {
  const places = useFilePlaces()
  return (
    <FolderColourProvider
      colours={places.data?.colours ?? {}}
      defaultColour={places.data?.defaultColour}
    >
      {children}
    </FolderColourProvider>
  )
}
