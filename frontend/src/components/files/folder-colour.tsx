"use client"

import { Check } from "@/components/icons"
import { ChoiceGrid } from "@/components/choice-card"
import { get } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { FilePlaces } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import {
  FOLDER_COLOURS,
  FOLDER_COLOUR_NAMES,
  FolderColourProvider,
  FolderSwatch,
  type FolderColour,
} from "@/components/file-icon"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/**
 * A folder's colour, picked by looking: each choice is the folder as it would
 * be drawn. The chosen one is `bg-accent`, which is what a selection is
 * everywhere (§3), rather than a ring in the colour it already is.
 */
export function FolderColourSwatches({
  value,
  onPick,
  className,
}: {
  value: FolderColour
  onPick: (colour: FolderColour) => void
  className?: string
}) {
  return (
    <ChoiceGrid
      mode="single"
      label="Folder colour"
      className={cn(
        "flex w-full flex-wrap items-center gap-0.5 self-center max-sm:max-w-60 pointer-coarse:max-w-60",
        className,
      )}
    >
      {FOLDER_COLOURS.map((colour) => (
        <Tooltip key={colour}>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-choice-control
              role="radio"
              aria-checked={value === colour}
              aria-label={FOLDER_COLOUR_NAMES[colour]}
              onClick={() => value !== colour && onPick(colour)}
              className={cn(
                "grid size-7 place-items-center rounded-md focus-ring transition-colors hover:bg-row-hover max-sm:size-11 pointer-coarse:size-11",
                value === colour && "bg-accent hover:bg-accent",
              )}
            >
              <FolderSwatch colour={colour} className="size-5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>{FOLDER_COLOUR_NAMES[colour]}</TooltipContent>
        </Tooltip>
      ))}
    </ChoiceGrid>
  )
}

/** The same choice behind a trigger: the folder you are in, drawn in the strip. */
export function FolderColourMenu({
  value,
  onPick,
  children,
  label = "Colour this folder",
}: {
  value: FolderColour
  onPick: (colour: FolderColour) => void
  children: React.ReactNode
  label?: string
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        <DropdownMenuLabel className="eyebrow py-1">{label}</DropdownMenuLabel>
        {FOLDER_COLOURS.map((colour) => (
          <DropdownMenuItem key={colour} onSelect={() => onPick(colour)}>
            <FolderSwatch colour={colour} className="size-3.5" />
            <span className="min-w-0 flex-1 truncate">{FOLDER_COLOUR_NAMES[colour]}</span>
            {value === colour && <Check className="size-3.5" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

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
