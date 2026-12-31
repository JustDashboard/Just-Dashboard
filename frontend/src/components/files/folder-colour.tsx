"use client"

import { Check } from "@/components/icons"
import { ChoiceGrid } from "@/components/choice-card"
import { cn } from "@/lib/utils"
import { rowChosen } from "@/components/row-list"
import { FolderSwatch } from "@/components/file-icon"
import { FOLDER_COLOURS, FOLDER_COLOUR_NAMES, type FolderColour } from "@/components/folder-colours"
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
 * be drawn. The chosen one takes a chosen row's fill, which is what a
 * selection is everywhere (§3), rather than a ring in the colour it already is.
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
                "grid size-7 place-items-center rounded-lg focus-ring transition-colors hover:bg-row-hover max-sm:size-11 pointer-coarse:size-11",
                value === colour && rowChosen,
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
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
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
