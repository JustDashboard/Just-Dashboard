"use client"

import { ChevronDown } from "@/components/icons"
import { ChipCount, FilterChip } from "@/components/chips"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useBelow } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"

type FilterOption<T extends string> = {
  value: T
  label: string
  count?: number
  mark?: React.ReactNode
  warning?: boolean
  danger?: boolean
  title?: string
}

/** One active filter. A short menu keeps the search and first results together on a phone. */
export function FilterChoices<T extends string>({
  all,
  menuLabel,
  showAll,
  options,
  value,
  onChange,
}: {
  options: FilterOption<T>[]
  value: T
  onChange: (next: T) => void
} & (
  | { all: FilterOption<T>; menuLabel?: never; showAll?: boolean }
  // For a narrow column with its own All chip, keep the same menu on a desk.
  | { all?: never; menuLabel: string; showAll?: never }
)) {
  const phone = useBelow("sm")
  const menu = phone || !all
  const face = ({ label, count, warning, danger, mark }: FilterOption<T>) => (
    <>
      {mark}
      {label}
      {count !== undefined && (
        <ChipCount
          className={cn(
            menu && "ml-auto pl-4",
            warning && "text-warning",
            danger && "text-destructive",
          )}
        >
          {count}
        </ChipCount>
      )}
    </>
  )
  if (!options.length && !showAll) return null
  if (menu) {
    const active = options.find((item) => item.value === value)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <FilterChip
            selected={!!active}
            aria-pressed={undefined}
            aria-label={menuLabel && active ? `${menuLabel}: ${active.label}` : undefined}
            aria-description={active ? undefined : all?.label}
            className="min-w-0 shrink"
          >
            <span className="truncate">
              {menuLabel || showAll
                ? (active?.label ?? menuLabel ?? "Filters")
                : active
                  ? `Filters · ${active.label}`
                  : "Filters"}
            </span>
            <ChevronDown aria-hidden className="size-3 shrink-0" />
          </FilterChip>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-56">
          <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)}>
            {(all ? [all, ...options] : options).map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value} title={option.title}>
                {face(option)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return (showAll ? [all, ...options] : options).map((option) => (
    <FilterChip
      key={option.value}
      title={option.title}
      selected={value === option.value}
      onClick={() => onChange(value === option.value ? all.value : option.value)}
    >
      {face(option)}
    </FilterChip>
  ))
}
