"use client"

import { ChevronDown, Cross, RefreshClockwise } from "@/components/icons"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { SearchInput } from "@/components/search-input"
import { ListToolbar } from "@/components/toolbar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { TextShimmer } from "@/components/ui/text-shimmer"
import {
  FRESHNESS_COLOR,
  FRESHNESS_LABEL,
  REGISTRY_ANSWERS,
  type Freshness,
  type Use,
} from "@/components/docker/images"
import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"

type Chip = Exclude<Use, "all">

/**
 * The use chips, in the order they are asked about. In use is always drawn, as
 * the Containers page draws Running; the others only while there is one.
 */
const USES: { value: Chip; label: string; dot: string }[] = [
  { value: "running", label: "In use", dot: "bg-success" },
  { value: "unused", label: "Not in use", dot: "bg-faint" },
  { value: "untagged", label: "Untagged", dot: "bg-muted-foreground/30" },
]

/**
 * What narrows the list, on the page's own ground above it, in the Containers
 * toolbar's order (`ContainerToolbar`). The search opens the first line, and
 * at its far end how many are shown while anything narrows them, when the
 * registries were last asked (with Check now, where the Containers page says
 * its feed is live: an image's readings are its registry's answer, not a
 * feed), and Reclaim with what it gives back. The chips take the line under
 * it: who uses the images, the registry's answer (a menu, as the Containers
 * page's project is), and Clear.
 */
export function ImageToolbar({
  query,
  onQuery,
  counts,
  use,
  onUse,
  answers,
  state,
  onState,
  checkedAt,
  checking,
  checkFailed,
  onCheck,
  reclaim,
  shown,
  total,
  loaded,
  answersRead,
  onClear,
}: {
  query: string
  onQuery: (query: string) => void
  counts: Record<Chip, number>
  use: Use
  onUse: (use: Chip) => void
  /** How many images gave each registry answer. */
  answers: Partial<Record<Freshness, number>>
  state: Freshness | ""
  onState: (state: Freshness | "") => void
  /** When the registries last answered for any tag in use. */
  checkedAt?: string
  checking: boolean
  /** The last ask failed: the line offers it again rather than a time. */
  checkFailed: boolean
  onCheck: () => void
  /** The list's own verb, Reclaim (`ReclaimButton`), where the reader may remove. */
  reclaim?: React.ReactNode
  shown: number
  total: number
  /** A list has arrived: until then no count is said, since none is known. */
  loaded: boolean
  /** The registries' answers have arrived, or could not be read. */
  answersRead: boolean
  onClear: () => void
}) {
  const narrowed = query.trim() !== "" || use !== "all" || state !== ""
  const said = loaded && narrowed
  return (
    <ListToolbar
      search={
        <SearchInput
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="Name, version or id"
          aria-label="Find images"
        />
      }
      actions={
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
          {/* Said only while narrowed: the identity line already says how
              many there are. Its room is held from `sm` either way, so the
              line does not move when a key narrows the list. */}
          <span
            aria-hidden={said ? undefined : true}
            className="numeric text-hint text-muted-foreground max-sm:order-last sm:min-w-28 sm:text-right"
          >
            {said ? `${shown} of ${total} shown` : ""}
          </span>
          <span className="flex items-center gap-1 text-hint text-muted-foreground">
            {checking ? (
              <TextShimmer>Asking the registries…</TextShimmer>
            ) : checkFailed ? (
              <span className="text-warning">Registries not reached</span>
            ) : (
              checkedAt && (
                <span className="whitespace-nowrap">checked {relativeTime(checkedAt)}</span>
              )
            )}
            <Button size="xs" variant="ghost" disabled={checking} onClick={onCheck}>
              <RefreshClockwise
                className={cn(checking && "animate-spin motion-reduce:animate-none")}
              />
              {checkFailed ? "Try again" : "Check now"}
            </Button>
          </span>
          {reclaim}
        </div>
      }
      chips={
        // On a phone the strip scrolls sideways, and a chip's 44px press box
        // reaches 8px past its 28px face, which the strip clips (`ChipStrip`).
        // Here it has room for all of it: padding the margin takes back, so
        // nothing moves. It is not `ChipStrip`'s own, because a negative
        // margin there would replace the gap of a stack the strip stands in.
        <ChipStrip role="group" aria-label="Filters" className="max-sm:-my-2 max-sm:py-2">
          {USES.map(({ value, label, dot }) => {
            const count = counts[value]
            if (value !== "running" && count === 0 && use !== value) return null
            return (
              <FilterChip key={value} selected={use === value} onClick={() => onUse(value)}>
                <span aria-hidden className={cn("size-1.5 rounded-full", dot)} />
                {label}
                {loaded && <ChipCount>{count}</ChipCount>}
              </FilterChip>
            )
          })}
          {/* A registry is asked only about the tags in use: with none, there
              is no answer to narrow by, and no menu. It stands until the
              answers are read, which land after the list: it went as the
              list landed and came back with them. */}
          {(!loaded ||
            !answersRead ||
            state !== "" ||
            REGISTRY_ANSWERS.some((each) => (answers[each] ?? 0) > 0)) && (
            <RegistryMenu answers={answers} state={state} onState={onState} loaded={loaded} />
          )}
          {narrowed && (
            // An action, not a filter that is on: the outline every chip has
            // at rest, and no pressed state for a reader to hear.
            <FilterChip aria-label="Clear every filter" onClick={onClear}>
              Clear
              <Cross aria-hidden className="size-3" />
            </FilterChip>
          )}
        </ChipStrip>
      }
    />
  )
}

/**
 * The registry's answer as a menu, each answer with its dot and how many
 * images gave it: what wants doing first. Not a toggle, as the Containers
 * page's project menu is not: the chosen answer is in its name.
 */
function RegistryMenu({
  answers,
  state,
  onState,
  loaded,
}: {
  answers: Partial<Record<Freshness, number>>
  state: Freshness | ""
  onState: (state: Freshness | "") => void
  loaded: boolean
}) {
  const present = REGISTRY_ANSWERS.filter((each) => (answers[each] ?? 0) > 0 || each === state)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip
          selected={state !== ""}
          aria-pressed={undefined}
          disabled={!loaded}
          aria-label={state ? `Registry: ${FRESHNESS_LABEL[state]}` : "Registry: every answer"}
        >
          {state && <Dot state={state} />}
          <span className={cn("max-w-40 truncate", state === "outdated" && "text-warning")}>
            {state ? FRESHNESS_LABEL[state] : "Registry"}
          </span>
          <ChevronDown aria-hidden className="size-3" />
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuRadioGroup
          value={state}
          onValueChange={(next) => onState(next as Freshness | "")}
        >
          <DropdownMenuRadioItem value="">Every answer</DropdownMenuRadioItem>
          {present.map((each) => (
            <DropdownMenuRadioItem key={each} value={each}>
              <Dot state={each} />
              <span className={cn("truncate", each === "outdated" && "text-warning")}>
                {FRESHNESS_LABEL[each]}
              </span>
              <span className="numeric ml-auto pl-4 text-hint text-muted-foreground">
                {answers[each] ?? 0}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** An answer's dot, in the colour its rows say it in; the faint answer's is ringed to be seen. */
function Dot({ state }: { state: Freshness }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        state === "unknown" && "ring-1 ring-muted-foreground/50",
      )}
      style={{ background: FRESHNESS_COLOR[state] }}
    />
  )
}
