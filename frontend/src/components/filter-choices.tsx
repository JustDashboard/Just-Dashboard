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
  title?: string
}

/** One active filter. A short menu keeps the search and first results together on a phone. */
export function FilterChoices<T extends string>({
  all,
  options,
  value,
  onChange,
}: {
  all: FilterOption<T>
  options: FilterOption<T>[]
  value: T
  onChange: (next: T) => void
}) {
  const phone = useBelow("sm")
  const face = ({ label, count, warning, mark }: FilterOption<T>) => (
    <>
      {mark}
      {label}
      {count !== undefined && (
        <ChipCount className={cn(phone && "ml-auto pl-4", warning && "text-warning")}>
          {count}
        </ChipCount>
      )}
    </>
  )
  if (!options.length) return null
  if (phone) {
    const active = options.find((item) => item.value === value)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <FilterChip selected={!!active} aria-pressed={undefined}>
            Filters{active && ` · ${active.label}`}
            <ChevronDown aria-hidden className="size-3" />
          </FilterChip>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-56">
          <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)}>
            {[all, ...options].map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value} title={option.title}>
                {face(option)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return options.map((option) => (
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
