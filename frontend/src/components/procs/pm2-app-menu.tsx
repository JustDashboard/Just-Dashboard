"use client"

import { FilterChip } from "@/components/chips"
import { ChevronDown } from "@/components/icons"
import type { PM2App } from "@/components/procs/pm2-shared"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/**
 * One application's instances and nothing else, as a menu of every
 * application with its count, drawn as the Containers page's Project menu.
 * It is where the band's press went when `BarReading` was retired (#722):
 * the search narrows by what is typed, so `api` keeps `api-worker` too, and a
 * reader with many applications wants one cluster's workers alone.
 *
 * Its trigger keeps the chosen chip's face while one is chosen, but it is a
 * menu button, not a toggle: no `aria-pressed` beside the menu's own
 * `aria-expanded`, and the chosen application is in its name.
 */
export function PM2AppMenu({
  apps,
  app,
  total,
  several,
  onApp,
}: {
  apps: PM2App[]
  /** The chosen application's key, or "" for every one. */
  app: string
  /** Every process the list holds, the count beside "Every application". */
  total: number
  /** More than one account runs PM2, so a name says whose it is. */
  several: boolean
  onApp: (key: string) => void
}) {
  const chosen = apps.find((each) => each.key === app)
  const sorted = [...apps].sort(
    (a, b) => a.name.localeCompare(b.name) || a.daemonId.localeCompare(b.daemonId),
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip
          selected={Boolean(chosen)}
          aria-pressed={undefined}
          aria-label={chosen ? `Application: ${chosen.name}` : "Application: every application"}
        >
          <span className="max-w-40 truncate">{chosen ? chosen.name : "Every application"}</span>
          <ChevronDown aria-hidden className="size-3" />
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56 overflow-y-auto">
        <DropdownMenuRadioGroup value={chosen ? app : ""} onValueChange={onApp}>
          <DropdownMenuRadioItem value="">
            Every application
            <span className="numeric ml-auto pl-4 text-hint text-muted-foreground">{total}</span>
          </DropdownMenuRadioItem>
          {sorted.map((each) => (
            <DropdownMenuRadioItem key={each.key} value={each.key}>
              <span className="truncate">{each.name}</span>
              {several && (
                <span className="truncate text-hint text-muted-foreground">{each.daemonId}</span>
              )}
              <span className="numeric ml-auto pl-4 text-hint text-muted-foreground">
                {each.instances.length}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
