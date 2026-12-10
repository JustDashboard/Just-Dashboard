"use client"

import { ChevronDown, Cross, Trash } from "@/components/icons"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { SearchInput } from "@/components/search-input"
import { ListToolbar } from "@/components/toolbar"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { bytes, plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  STANDING_COLOR,
  holderHue,
  holderWords,
  type Holder,
  type Show,
} from "@/components/docker/volumes"

/**
 * The chips, in the order they are asked about, each with its standing's dot:
 * the same colours the rows' words carry. Unused is the verdict's and the
 * reclaim's; a volume another filesystem backs is none of them, and is found
 * by the search or with no chip pressed.
 */
const CHIPS: { value: Show; label: string; dot: string; tone?: "warning" }[] = [
  { value: "running", label: "In use", dot: STANDING_COLOR.running },
  { value: "stopped", label: "Stopped", dot: STANDING_COLOR.stopped },
  { value: "prunable", label: "Unused", dot: "var(--warning)", tone: "warning" },
  { value: "unprotected", label: "Not backed up", dot: "var(--faint)" },
]

/** A filter only an older visit could have left, said so it can be let go of. */
const LEFT: Partial<Record<Show, { label: string; dot: string }>> = {
  unmounted: { label: "Not mounted", dot: STANDING_COLOR.loose },
}

const HOLDER_HEADS: { kind: Holder["kind"]; label: string }[] = [
  { kind: "stack", label: "Stacks" },
  { kind: "container", label: "Containers on their own" },
  { kind: "none", label: "Nothing" },
]

/**
 * What narrows the list, on the page's own ground above it, in the Containers
 * toolbar's order (`ContainerToolbar`): the search, and at the line's far end
 * how many are shown while anything narrows them and the one verb the list
 * has, Reclaim, which deletes what nothing mounts and names the bytes; under
 * it the state chips that count and narrow, who holds the data (a menu, each
 * holder in its lane hue), and Clear.
 *
 * Where the Containers page says whether its readings are live, this says what
 * can be given back: a volume's size is read every half minute, not streamed.
 */
export function VolumeToolbar({
  query,
  onQuery,
  counts,
  show,
  onShow,
  holders,
  holder,
  onHolder,
  shown,
  total,
  loaded,
  reclaim,
  onClear,
}: {
  query: string
  onQuery: (query: string) => void
  counts: Record<Show, number>
  show: Show
  onShow: (show: Show) => void
  /** Who holds the volumes, most first. */
  holders: Holder[]
  holder: string
  onHolder: (key: string) => void
  shown: number
  total: number
  loaded: boolean
  /** What a reclaim would delete now; undefined where the reader may not. */
  reclaim?: { volumes: number; size: number; busy: boolean; onReclaim: () => void }
  onClear: () => void
}) {
  const narrowed = query.trim() !== "" || show !== "all" || holder !== ""
  const said = loaded && narrowed
  const chosen = holders.find((each) => each.key === holder)
  const left = LEFT[show]
  return (
    <ListToolbar
      search={
        <SearchInput
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="Volume, container or path"
          aria-label="Find volumes"
        />
      }
      actions={
        <div className="flex shrink-0 items-center gap-4">
          {/* Said only while narrowed, its room held from `sm` either way, so
              the line does not move when a key narrows the list. */}
          <span
            aria-hidden={said ? undefined : true}
            className="numeric text-hint text-muted-foreground max-sm:order-last sm:min-w-32 sm:text-right"
          >
            {said ? `${shown} of ${total} shown` : ""}
          </span>
          {reclaim && <ReclaimButton {...reclaim} />}
        </div>
      }
      chips={
        // One line at every width, scrolling sideways where the column is too
        // narrow for them all (as on a phone): how many there are depends on
        // the volumes, so a strip that wrapped moved the list when they landed.
        // A focused chip's ring is drawn inside it, or the scroll would clip it.
        <ChipStrip
          role="group"
          aria-label="Filters"
          className="sm:flex-nowrap sm:overflow-x-auto [&_:focus-visible]:outline-offset-[-2px]"
        >
          {/* Toggles, as the Containers chips are: a press on the chosen one
              lets go of it, so there is no All to press. */}
          {CHIPS.map(({ value, label, dot, tone }) => {
            const count = counts[value]
            // In use is always drawn, so the strip holds its line before the list lands.
            if (value !== "running" && count === 0 && show !== value) return null
            return (
              <FilterChip
                key={value}
                selected={show === value}
                onClick={() => onShow(show === value ? "all" : value)}
              >
                <span
                  aria-hidden
                  data-slot="chip-dot"
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ background: dot }}
                />
                {label}
                {loaded && (
                  <ChipCount className={cn(tone === "warning" && "text-warning opacity-100")}>
                    {count}
                  </ChipCount>
                )}
              </FilterChip>
            )
          })}
          {left && (
            <FilterChip selected onClick={() => onShow("all")}>
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: left.dot }}
              />
              {left.label}
              {loaded && <ChipCount>{counts[show]}</ChipCount>}
            </FilterChip>
          )}
          {(holders.length > 1 || holder !== "") && (
            <HolderMenu
              holders={holders}
              holder={holder}
              chosen={chosen}
              total={total}
              onHolder={onHolder}
            />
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
 * The prune, named by what it gives back. It stands at the toolbar's end while
 * there is anything to give back, and is gone, not greyed, when there is
 * nothing: the verdict beside the page's name already says so.
 */
function ReclaimButton({
  volumes,
  size,
  busy,
  onReclaim,
}: {
  volumes: number
  size: number
  busy: boolean
  onReclaim: () => void
}) {
  // Below `lg` the search line has no room left for it (a tablet with the
  // sidebar open), so a button landing here would push the list down a line:
  // there the page's own menu holds it (`VolumesPage`).
  if (busy) {
    return (
      <span className="flex h-8 items-center text-hint max-lg:hidden">
        <TextShimmer>Reclaiming…</TextShimmer>
      </span>
    )
  }
  if (volumes === 0) return null
  return (
    <Button
      size="sm"
      variant="outline"
      data-slot="reclaim"
      className="max-lg:hidden"
      onClick={onReclaim}
      title={`Delete the ${plural(volumes, "volume")} nothing mounts, running or stopped`}
    >
      <Trash className="text-warning" />
      Reclaim {size > 0 ? bytes(size) : plural(volumes, "volume")}
    </Button>
  )
}

/**
 * Who holds the data, as a menu of every holder by kind, each in its lane hue
 * with how many volumes and how much it keeps. Its trigger keeps the chosen
 * chip's face while one is chosen, but it is a menu button, not a toggle, and
 * the chosen holder is in its name.
 */
function HolderMenu({
  holders,
  holder,
  chosen,
  total,
  onHolder,
}: {
  holders: Holder[]
  holder: string
  chosen?: Holder
  total: number
  onHolder: (key: string) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip
          selected={holder !== ""}
          aria-pressed={undefined}
          aria-label={chosen ? `Holder: ${holderWords(chosen)}` : "Holder: every holder"}
        >
          {chosen && chosen.kind !== "none" && <Hue holder={chosen} />}
          <span className="max-w-40 truncate">{chosen ? holderWords(chosen) : "Every holder"}</span>
          <ChevronDown aria-hidden className="size-3" />
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-64 overflow-y-auto">
        <DropdownMenuRadioGroup value={holder} onValueChange={onHolder}>
          <DropdownMenuRadioItem value="">
            Every holder
            <span className="numeric ml-auto pl-4 text-hint text-muted-foreground">{total}</span>
          </DropdownMenuRadioItem>
          {HOLDER_HEADS.map(({ kind, label }) => {
            const ofKind = holders.filter((each) => each.kind === kind)
            if (ofKind.length === 0) return null
            return (
              <div key={kind} role="group" aria-label={label}>
                <DropdownMenuSeparator />
                {kind !== "none" && (
                  <DropdownMenuLabel className="text-hint font-normal text-faint">
                    {label}
                  </DropdownMenuLabel>
                )}
                {ofKind.map((each) => (
                  <DropdownMenuRadioItem key={each.key} value={each.key}>
                    {each.kind !== "none" && <Hue holder={each} />}
                    <span
                      className={cn("truncate", each.kind === "none" && "text-muted-foreground")}
                    >
                      {holderWords(each)}
                    </span>
                    {each.down && <span className="shrink-0 text-hint text-warning">down</span>}
                    <span className="numeric ml-auto shrink-0 pl-4 text-hint text-muted-foreground">
                      {plural(each.volumes.length, "volume")}
                      {each.size > 0 && ` · ${bytes(each.size)}`}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </div>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A holder's lane hue, the swatch its rows and tiles carry. */
function Hue({ holder }: { holder: Holder }) {
  return (
    <span
      aria-hidden
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: holderHue(holder) }}
    />
  )
}
