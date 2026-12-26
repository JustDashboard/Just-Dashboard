"use client"

import { FilterChip } from "@/components/chips"
import { ChevronDown } from "@/components/icons"
import { softwareGroups, softwareName } from "@/components/packages/inventory"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { bytes, plural } from "@/lib/format"
import type { InstalledPackage } from "@/lib/types"

/**
 * The software the inventory is made of, largest first, as a menu that
 * narrows the list to one, dependencies included. It was the On disk band's
 * press until December 2026, when `BarReading` was retired (#722); the menu
 * holds every group rather than the five a bar had room for, each with its
 * bytes and how many packages it is, as the Volumes page's holder menu does.
 * Its trigger keeps the chosen chip's face while one is chosen, but it is a
 * menu button, not a toggle: the chosen software is in its name.
 */
export function SoftwareMenu({
  packages,
  software,
  onSoftware,
}: {
  packages: InstalledPackage[]
  software: string
  onSoftware: (key: string) => void
}) {
  const groups = softwareGroups(packages)
  if (groups.length < 2 && !software) return null
  const name = software ? softwareName(software) : ""
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip
          selected={software !== ""}
          aria-pressed={undefined}
          aria-label={software ? `Software: ${name}` : "Software: all software"}
        >
          <span className="max-w-40 truncate">{software ? name : "All software"}</span>
          <ChevronDown aria-hidden className="size-3" />
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-64 [--menu-limit:--spacing(96)]">
        <DropdownMenuRadioGroup value={software} onValueChange={onSoftware}>
          <DropdownMenuRadioItem value="">
            All software
            <Figures count={packages.length} />
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          {groups.map((group) => (
            <DropdownMenuRadioItem key={group.key} value={group.key}>
              <span className="truncate">{group.name}</span>
              <Figures count={group.count} size={group.size} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Figures({ count, size }: { count: number; size?: number }) {
  return (
    <span className="numeric ml-auto pl-4 text-hint whitespace-nowrap text-muted-foreground">
      {size ? `${bytes(size)} · ` : ""}
      {plural(count, "package")}
    </span>
  )
}
