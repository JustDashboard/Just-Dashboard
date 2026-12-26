"use client"

import { useEffect } from "react"
import { ChevronDown, Cross, Trash } from "@/components/icons"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { SearchInput } from "@/components/search-input"
import { Segments } from "@/components/segments"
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
import { useBelow } from "@/lib/breakpoints"
import { bytes, plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  STANDING_COLOR,
  holderHue,
  type OwnerShare,
  type Show,
  type VolumeOwnerKind,
} from "@/components/docker/volumes"

export type VolumeView = "list" | "holders"

/**
 * The chips, in the order they are asked about: where each volume stands
 * (which split every volume between them), what a prune would take, and what
 * no backup covers. The toned one only while there is one.
 */
const CHIPS: { value: Exclude<Show, "all">; label: string; dot: string; warning?: boolean }[] = [
  { value: "running", label: "In use", dot: STANDING_COLOR.running },
  { value: "stopped", label: "Stopped", dot: STANDING_COLOR.stopped },
  { value: "unmounted", label: "Not mounted", dot: STANDING_COLOR.loose },
  { value: "prunable", label: "Reclaimable", dot: STANDING_COLOR.down, warning: true },
  { value: "unprotected", label: "No current backup", dot: STANDING_COLOR.anonymous },
]

const KIND_HEADS: { kind: VolumeOwnerKind; label: string }[] = [
  { kind: "deployment", label: "Deployments" },
  { kind: "stack", label: "Compose projects" },
  { kind: "dashboard", label: "This dashboard" },
  { kind: "container", label: "Containers" },
]

/**
 * What narrows the list, on the page's own ground above it, in the Containers
 * toolbar's order (`ContainerToolbar`): the search, and at the line's far end
 * how many are shown while anything narrows them, whether the list is cut
 * into who holds the volumes (only where more than one does), and Reclaim;
 * under it the chips that count and narrow, who holds the volumes (a menu),
 * and Clear.
 *
 * Reclaim stands where the Containers list says Live: the list's one verb,
 * Docker's prune over every volume nothing mounts, with the bytes it frees on
 * its face. Pointed at or focused, it marks the rows it would take
 * (`onHint`), so what it deletes is seen in the list before it is asked.
 */
export function VolumeToolbar({
  query,
  onQuery,
  counts,
  show,
  onShow,
  owners,
  holder,
  onHolder,
  view,
  onView,
  shown,
  total,
  loaded,
  failed,
  manyOwners,
  reclaim,
  onClear,
}: {
  query: string
  onQuery: (query: string) => void
  /** How many each chip would keep; undefined for a chip that cannot be asked (no coverage). */
  counts: Partial<Record<Exclude<Show, "all">, number>>
  show: Show
  onShow: (show: Show) => void
  owners: OwnerShare[]
  /** The chosen owner's key, or "" for every one. */
  holder: string
  onHolder: (key: string) => void
  view: VolumeView
  onView: (view: VolumeView) => void
  shown: number
  total: number
  /** A list has arrived: until then no count is said, since none is known. */
  loaded: boolean
  /** No list will come: nothing waits for one. */
  failed?: boolean
  /** More than one owner when the list last landed: the toggle's room is held only then. */
  manyOwners: boolean
  /** The reclaim the reader may run; undefined where they may not destroy. */
  reclaim?: {
    /** What a prune would take, by count and bytes; undefined until the list is read. */
    share?: { count: number; size: number }
    /** Whether there was something to reclaim when the list last landed: its room is held then. */
    remembered: boolean
    running: boolean
    onReclaim: () => void
    onHint: (on: boolean) => void
  }
  onClear: () => void
}) {
  const narrowed = query.trim() !== "" || show !== "all" || holder !== ""
  const said = loaded && narrowed
  const chosen = owners.find((each) => each.owner.key === holder)?.owner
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
        <div className="flex min-w-0 flex-wrap items-center gap-4">
          {/* Said only while narrowed, its room held from `sm` either way, so
              the line does not move when a key narrows the list. */}
          <span
            aria-hidden={said ? undefined : true}
            className="numeric text-hint text-muted-foreground max-sm:order-last max-sm:empty:hidden sm:min-w-32 sm:text-right"
          >
            {said ? `${shown} of ${total} shown` : ""}
          </span>
          {((!loaded && !failed && manyOwners) || owners.length > 1) && (
            <Segments
              label="Show"
              value={view}
              onChange={onView}
              disabled={!loaded}
              options={[
                { value: "list", label: "List" },
                { value: "holders", label: "By holder" },
              ]}
              className="max-md:hidden"
            />
          )}
          {reclaim && <Reclaim {...reclaim} loaded={loaded} failed={failed} />}
        </div>
      }
      chips={
        <ChipStrip
          role="group"
          aria-label="Filters"
          bleed={false}
          className="max-sm:flex-wrap max-sm:gap-y-4 max-sm:overflow-visible"
        >
          <VolumeFilters
            counts={counts}
            show={show}
            onShow={onShow}
            total={total}
            loaded={loaded}
            failed={failed}
          />
          {/* Its room is held before the list lands where the list had
              holders to choose between last time, as the toggle's is: on a
              tablet with the sidebar open it is what takes the chips to a
              second line. */}
          {(owners.length > 1 || holder !== "" || (!loaded && !failed && manyOwners)) && (
            <HolderMenu
              owners={owners}
              holder={holder}
              chosen={chosen}
              total={total}
              onHolder={onHolder}
              disabled={!loaded}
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

/** The same choices in one menu on a phone, including backup coverage. */
function VolumeFilters({
  counts,
  show,
  onShow,
  total,
  loaded,
  failed,
}: Pick<
  Parameters<typeof VolumeToolbar>[0],
  "counts" | "show" | "onShow" | "total" | "loaded" | "failed"
>) {
  const phone = useBelow("sm")
  // Keep an active filter available to clear, even when a poll fails or
  // empties it. An absent count means the question cannot be answered.
  const filters = CHIPS.filter(({ value }) => {
    if (value === show) return true
    if (failed) return false
    if (!loaded) return true
    const count = counts[value]
    return count !== undefined && (value === "running" || count > 0)
  })
  if (!filters.length) return null
  const face = ({ value, label, dot, warning }: (typeof CHIPS)[number]) => (
    <>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: dot }} />
      {label}
      {loaded && (
        <ChipCount className={cn(phone && "ml-auto pl-4", warning && "text-warning opacity-100")}>
          {counts[value] ?? 0}
        </ChipCount>
      )}
    </>
  )
  if (phone) {
    const active = filters.find(({ value }) => value === show)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <FilterChip selected={!!active} aria-pressed={undefined}>
            Filters{active && ` · ${active.label}`}
            <ChevronDown aria-hidden className="size-3" />
          </FilterChip>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-56">
          <DropdownMenuRadioGroup value={show} onValueChange={(next) => onShow(next as Show)}>
            <DropdownMenuRadioItem value="all">
              All volumes{loaded && <Figures count={total} />}
            </DropdownMenuRadioItem>
            {filters.map((filter) => (
              <DropdownMenuRadioItem key={filter.value} value={filter.value}>
                {face(filter)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return filters.map((filter) => (
    <FilterChip
      key={filter.value}
      selected={show === filter.value}
      onClick={() => onShow(show === filter.value ? "all" : filter.value)}
    >
      {face(filter)}
    </FilterChip>
  ))
}

/**
 * Reclaim, with what it frees on its face. Before the list it stands
 * unpressable where there was something to reclaim last time, so the line
 * holds its shape on a phone, where the verbs are a line of their own.
 */
function Reclaim({
  share,
  remembered,
  running,
  onReclaim,
  onHint,
  loaded,
  failed,
}: NonNullable<Parameters<typeof VolumeToolbar>[0]["reclaim"]> & {
  loaded: boolean
  failed?: boolean
}) {
  const waiting = !loaded && !failed && remembered
  const drawn = !running && (waiting || (share !== undefined && share.count > 0))
  // The marks go with the button. One taken away under the pointer or the
  // keyboard (a poll that left nothing to reclaim, a reclaim under way, the
  // list emptied) hears no leave and no blur, and its marks would stay for
  // the next rows a prune would take, with nothing pointed at.
  useEffect(() => {
    if (!drawn) onHint(false)
  }, [drawn, onHint])
  useEffect(() => () => onHint(false), [onHint])
  if (running) {
    return (
      <span className="flex h-8 items-center text-hint">
        <TextShimmer>Reclaiming…</TextShimmer>
      </span>
    )
  }
  if (!drawn) return null
  const face = share
    ? share.size > 0
      ? `Reclaim ${bytes(share.size)}`
      : `Reclaim ${plural(share.count, "volume")}`
    : "Reclaim"
  return (
    <Button
      size="sm"
      variant="outline"
      data-slot="volume-reclaim"
      disabled={waiting}
      title={
        share
          ? `Deletes the ${plural(share.count, "volume")} no container mounts, running or stopped`
          : undefined
      }
      onClick={onReclaim}
      // A finger has no hover: its press is the reclaim, and the dialog names
      // what goes. Only a pointer that can rest on the button marks the rows.
      onPointerEnter={(event) => event.pointerType !== "touch" && onHint(true)}
      onPointerLeave={() => onHint(false)}
      // The keyboard's focus marks them; the focus a press or a closing
      // dialog leaves on the button does not, or a tap's marks would stay
      // until something else was touched.
      onFocus={(event) => event.currentTarget.matches(":focus-visible") && onHint(true)}
      onBlur={() => onHint(false)}
    >
      <Trash />
      {face}
    </Button>
  )
}

/**
 * Who holds the volumes, as a menu of every owner by kind, each with how many
 * volumes it holds and their bytes: the band of holders the page opened on
 * until 10 Dec 2026, as the Containers list's project menu. Its trigger keeps
 * the chosen chip's face while one is chosen, but it is a menu button, not a
 * toggle: the chosen owner is in its name.
 */
function HolderMenu({
  owners,
  holder,
  chosen,
  total,
  onHolder,
  disabled,
}: {
  owners: OwnerShare[]
  holder: string
  chosen?: OwnerShare["owner"]
  total: number
  onHolder: (key: string) => void
  /** Standing unpressable for its room before the list lands. */
  disabled?: boolean
}) {
  const nobody = owners.find((each) => each.owner.kind === "none")
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <FilterChip
          selected={holder !== ""}
          aria-pressed={undefined}
          aria-label={
            chosen ? `Holder: ${chosen.name}` : holder ? "Holder" : "Holder: every holder"
          }
        >
          {chosen?.kind === "stack" && <Hue owner={chosen} />}
          {/* A remembered holder waiting for the containers to say whose is
              whose has no name yet, and is not every holder either. */}
          <span className="max-w-40 truncate">
            {chosen ? chosen.name : holder ? "Holder" : "Every holder"}
          </span>
          <ChevronDown aria-hidden className="size-3" />
        </FilterChip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-64 [--menu-limit:--spacing(96)]">
        <DropdownMenuRadioGroup value={holder} onValueChange={onHolder}>
          <DropdownMenuRadioItem value="">
            Every holder
            <Figures count={total} />
          </DropdownMenuRadioItem>
          {KIND_HEADS.map(({ kind, label }) => {
            const ofKind = owners.filter((each) => each.owner.kind === kind)
            if (ofKind.length === 0) return null
            return (
              <div key={kind} role="group" aria-label={label}>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-hint font-normal text-faint">
                  {label}
                </DropdownMenuLabel>
                {ofKind.map((each) => (
                  <DropdownMenuRadioItem key={each.owner.key} value={each.owner.key}>
                    {each.owner.kind === "stack" && <Hue owner={each.owner} />}
                    <span className="truncate">{each.owner.name}</span>
                    <Figures count={each.count} size={each.size} />
                  </DropdownMenuRadioItem>
                ))}
              </div>
            )
          })}
          {nobody && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuRadioItem value={nobody.owner.key}>
                Nothing mounts them
                <Figures count={nobody.count} size={nobody.size} />
              </DropdownMenuRadioItem>
            </>
          )}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Figures({ count, size }: { count: number; size?: number }) {
  return (
    <span className="numeric ml-auto pl-4 text-hint whitespace-nowrap text-muted-foreground">
      {size ? `${bytes(size)} · ` : ""}
      {count}
    </span>
  )
}

/** A compose project's lane hue, the swatch its rows and chips carry. */
function Hue({ owner }: { owner: OwnerShare["owner"] }) {
  return (
    <span
      aria-hidden
      className="size-1.5 shrink-0 rounded-full"
      style={{ background: holderHue({ kind: "stack", name: owner.name }) }}
    />
  )
}
