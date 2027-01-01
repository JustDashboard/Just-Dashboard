"use client"

import { useMemo, useState } from "react"
import { Check, ChevronDown, Cross, EyeOff } from "@/components/icons"
import { cn } from "@/lib/utils"
import { bytes, grouped } from "@/lib/format"
import { latency } from "@/lib/requests"
import type { LogFacet, LogLine } from "@/lib/types"
import type { LogFields, LogFilterState } from "@/components/logs/types"
import {
  clearField,
  describePredicate,
  exactValue,
  fieldsEqual,
  fieldsOf,
  hideField,
  lineValue,
  matchFields,
  parsePredicate,
  toggleField,
  type LogLevel,
} from "@/lib/log/filter"
import { fieldOf, isFilterable } from "@/lib/log/fields"
import { readingFilter } from "@/lib/log/insights"
import type { LensView, LogLens } from "@/lib/log/lenses"
import { FieldMark, FieldValue } from "@/components/logs/field-value"
import {
  readingPressed,
  type LensReadingTile,
  type LensReadingsState,
} from "@/components/logs/lens-readings"
import { LevelChips, presentLevels } from "@/components/logs/filter-bar"
import { readingFor, readingShown, unaskedReadings } from "@/components/logs/logs-model"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { IconAction } from "@/components/icon-action"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"

/** How many of a key's values the popover lists. */
const TOP = 8

const NO_VIEWS: LensView[] = []
const NO_TILES: LensReadingTile[] = []

function sameLevels(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((level) => b.includes(level))
}

function viewSelected(view: LensView, filter: LogFilterState) {
  return (
    fieldsEqual(fieldsOf(filter), view.fields ?? {}) &&
    sameLevels(filter.levels, view.levels ?? []) &&
    (view.q === undefined || filter.q === view.q)
  )
}

/**
 * Applying a view replaces the question's fields and levels — it is a
 * question of its own, not a narrowing of the last one — and its search only
 * if it has one. Pressing the chosen view again lets all of that go.
 */
function applyView(filter: LogFilterState, view: LensView): LogFilterState {
  if (viewSelected(view, filter)) {
    return { ...filter, fields: {}, levels: [], ...(view.q !== undefined ? { q: "" } : {}) }
  }
  return {
    ...filter,
    fields: view.fields ?? {},
    levels: view.levels ?? [],
    ...(view.q !== undefined ? { q: view.q } : {}),
  }
}

function levelHolds(line: LogLine, levels: readonly LogLevel[] | undefined) {
  return !levels?.length || levels.includes((line.level || "unknown") as LogLevel)
}

/**
 * A view's count out of History's facets, where it can be read off them: a
 * view on one key's plain values is the sum of those values' counts, one on
 * levels alone the sum of theirs. Anything else would need its own search,
 * and a chip that says nothing is better than one that guesses.
 */
function countFromFacets(view: LensView, facets: Record<string, LogFacet>): number | undefined {
  const entries = Object.entries(view.fields ?? {})
  const sum = (key: string, values: readonly string[]) => {
    const facet = facets[key]
    if (!facet) return undefined
    const wanted = new Set(values.map((v) => v.toLowerCase()))
    return facet.values.reduce((n, v) => (wanted.has(v.value.toLowerCase()) ? n + v.count : n), 0)
  }
  if (entries.length === 0 && view.levels?.length) return sum("level", view.levels)
  if (entries.length === 1 && !view.levels?.length) {
    const [key, values] = entries[0]
    // Plain values only: a negation or a comparison is not a sum of rows.
    if (values.every((v) => exactValue(v) === v && v !== "*")) return sum(key, values)
  }
  return undefined
}

/**
 * A predicate in the words its chip says it in: a duration or a size as the
 * figure it is ("≥ 1.84s", which a press on a response time sets) rather than
 * the milliseconds or bytes the server is asked in.
 */
function predicateText(key: string, raw: string) {
  const p = parsePredicate(raw)
  const kind = fieldOf(key).kind
  if (p && (p.op === "gt" || p.op === "ge" || p.op === "lt" || p.op === "le")) {
    const figure =
      kind === "duration" ? latency(p.value) : kind === "bytes" ? bytes(p.value) : undefined
    if (figure) return `${COMPARE[p.op]} ${figure}`
  }
  return describePredicate(raw)
}

const COMPARE = { gt: ">", ge: "≥", lt: "<", le: "≤" } as const

type Tally = { value: string; count: number; errors: number }

/** A key's top values over lines already on screen: the live pane's facets. */
function tally(lines: LogLine[], key: string): { values: Tally[]; missing: number } {
  const counts = new Map<string, Tally>()
  let missing = 0
  for (const line of lines) {
    if (line.cont) continue
    const value = lineValue(line, key)
    if (value === undefined) {
      missing++
      continue
    }
    const entry = counts.get(value) ?? { value, count: 0, errors: 0 }
    entry.count++
    if (line.level === "error" || line.level === "critical") entry.errors++
    counts.set(value, entry)
  }
  return { values: [...counts.values()].sort((a, b) => b.count - a.count), missing }
}

/**
 * The lens's row: the questions a reader of this log asks first, one press
 * each, and the values its lines carry, ranked.
 *
 * One row that scrolls sideways rather than wrapping, like the level chips
 * under it — a third row of chrome is already one more than the lines want.
 * The quick views are chips with their counts; the fields are one chip
 * opening a popover of each facet's top values, because a chip per facet was
 * a row of ten buttons; and what is narrowed shows as chips that say so and
 * go on a press, including a lens's own defaults, which hide its noise in the
 * open rather than behind the reader's back.
 *
 * Counts in History come from the search's facets; in Live they are tallied
 * here over the lines on screen — the popover's only while it is open.
 *
 * What is narrowed leads the row, with Fields beside it and the views after:
 * on a phone the row is a few chips wide, and a filter scrolled out of sight
 * is lines missing for no reason the reader can see. Fields sits by it
 * because the popover, closing, hands the focus back to Fields, and one at
 * the far end of the row scrolled the narrowing away as it came into view.
 *
 * Show each count once. When the row owns the readings, use the lens's
 * window for a matching quick view and give any other reading its own
 * chip. When the page shows the readings elsewhere (`answered`), omit
 * the corresponding chip counts. Counting the visible lines as well
 * would give two answers over different windows.
 *
 * It is the pane's one filter row. The level chips used to sit a row lower,
 * on the strip above the lines with the chart between the two, so the
 * narrowings were in two places and the reader had to find both; they lead
 * the questions now, and what Options holds is drawn here as chips while it
 * is set (`applied`). "Clear filters" stands at the row's end, outside its
 * scroll, whenever anything narrows the lines.
 */
export function LensBar({
  inSheet,
  lens,
  lensId,
  filter,
  onFilterChange,
  lines,
  facets,
  readings,
  answered,
  levelCounts,
  applied,
  arriving,
  onClear,
}: {
  /** A phone's Filters sheet has space to wrap every choice. */
  inSheet?: boolean
  lens: LogLens | undefined
  /** The lens the lines were read through, which names event values. */
  lensId?: string
  filter: LogFilterState
  onFilterChange: (filter: LogFilterState) => void
  /** The live buffer, for tallies; absent in History. */
  lines?: LogLine[]
  /** History's facets over every match; absent in Live. */
  facets?: Record<string, LogFacet>
  /** The lens's readings, drawn as the chips' figures. */
  readings?: LensReadingsState
  /** Readings shown elsewhere on the page. Matching chips omit their counts. */
  answered?: LensReadingsState
  /** How many lines of each level the reading on screen holds. */
  levelCounts: Record<string, number>
  /** What Options has set, as chips that clear it. */
  applied?: React.ReactNode
  /** The lines are still on their way, and chips may come with them. */
  arriving?: boolean
  /** Lets every narrowing go; offered while there is one. */
  onClear?: () => void
}) {
  const fields = fieldsOf(filter)
  const views = lens?.views ?? NO_VIEWS
  const tiles = readings?.tiles ?? NO_TILES
  const unasked = useMemo(() => unaskedReadings(views, tiles), [views, tiles])

  const counts = useMemo(() => {
    const out = new Map<string, number>()
    if (facets) {
      for (const view of views) {
        const n = countFromFacets(view, facets)
        if (n !== undefined) out.set(view.id, n)
      }
    } else if (lines) {
      for (const view of views) {
        let n = 0
        for (const line of lines) {
          if (!line.cont && levelHolds(line, view.levels) && matchFields(line, view.fields ?? {}))
            n++
        }
        out.set(view.id, n)
      }
    }
    return out
  }, [views, facets, lines])

  const defaults = lens?.defaults
  // A lens whose defaults are levels alone — ClickHouse's "Info and above" —
  // is on them with no field narrowed; one with fields never is, since an
  // empty filter is not its fields.
  const onDefaults =
    defaults !== undefined &&
    fieldsEqual(fields, defaults.fields ?? {}) &&
    (!defaults.levels || sameLevels(filter.levels, defaults.levels))
  const selectedView = views.find((view) => viewSelected(view, filter))
  const selectedReading = unasked.find((tile) => readingPressed(tile.reading, filter))
  const predicateKeys = selectedView || selectedReading || onDefaults ? [] : Object.keys(fields)

  const setFields = (next: LogFields) => onFilterChange({ ...filter, fields: next })
  const asks = views.length > 0 || unasked.length > 0 || Boolean(lens?.facets.length)
  // The rule between what narrows and what asks, only once something stands before it.
  const leads =
    onDefaults ||
    predicateKeys.length > 0 ||
    Boolean(applied) ||
    presentLevels(filter, levelCounts).length > 0

  // A log with no lens and no levels has nothing to narrow it by here.
  if (!inSheet && !asks && !leads && !onClear && !arriving) return null

  const chips = (
    <>
      {onDefaults && (
        <FilterChip
          selected
          aria-label={`Clear the ${defaults.label.toLowerCase()} filter`}
          title="The lens hides these by default — press to show them"
          onClick={() =>
            onFilterChange({
              ...filter,
              fields: {},
              levels: defaults.levels ? [] : filter.levels,
            })
          }
        >
          {defaults.label}
          <Cross aria-hidden className="size-3 text-muted-foreground" />
        </FilterChip>
      )}

      {predicateKeys.map((key) => {
        const label = fieldOf(key).label
        const values = fields[key]
        const only = values.length === 1 ? parsePredicate(values[0]) : null
        return (
          <FilterChip
            key={key}
            selected
            aria-label={`Clear the ${label} filter`}
            title={`${label}: ${values.map((v) => predicateText(key, v)).join(" or ")} — press to clear`}
            onClick={() => setFields(clearField(fields, key))}
          >
            <span className="text-muted-foreground">{label}</span>
            {/* One value is drawn as what it is — an address with its
                  network, a user in its hue, an event in its tone — as the
                  request record's chips draw theirs. */}
            {only?.op === "eq" ? (
              <span className="flex max-w-48 min-w-0 items-center gap-1 [&_img]:size-3 [&_svg]:size-3">
                <FieldMark name={key} value={only.value} />
                <FieldValue name={key} value={only.value} compact lens={lensId} />
              </span>
            ) : (
              <span className="max-w-48 truncate font-id">
                {values.map((v) => predicateText(key, v)).join(", ")}
              </span>
            )}
            <Cross aria-hidden className="size-3 text-muted-foreground" />
          </FilterChip>
        )
      })}

      {applied}

      <LevelChips
        wrap={inSheet}
        filter={filter}
        onFilterChange={onFilterChange}
        counts={levelCounts}
      />

      {asks && leads && !inSheet && (
        <span
          aria-hidden
          className="box-content h-4 w-px shrink-0 bg-border bg-clip-content px-1"
        />
      )}

      {lens && lens.facets.length > 0 && (
        <FieldsPopover
          lens={lens}
          lensId={lensId}
          fields={fields}
          onFieldsChange={setFields}
          lines={lines}
          facets={facets}
        />
      )}

      {views.map((view) => {
        const tile = readingFor(view, tiles)
        const drawn = answered && readingFor(view, answered.tiles)
        const count = counts.get(view.id)
        return (
          <FilterChip
            key={view.id}
            selected={selectedView === view}
            onClick={() => onFilterChange(applyView(filter, view))}
            title={
              tile && readings
                ? readingTitle(tile, readings.window)
                : drawn && answered
                  ? readingTitle(drawn, answered.window)
                  : view.requires
                    ? `Logged only with ${view.requires} set`
                    : undefined
            }
          >
            {view.label}
            {tile && readings ? (
              <ReadingCount tile={tile} window={readings.window} />
            ) : (
              !drawn && count !== undefined && count > 0 && <ChipCount>{grouped(count)}</ChipCount>
            )}
          </FilterChip>
        )
      })}

      {readings &&
        unasked.map((tile) => {
          const pressed = selectedReading === tile
          return (
            <FilterChip
              key={tile.reading.id}
              selected={pressed}
              title={readingTitle(tile, readings.window)}
              onClick={() =>
                onFilterChange(
                  pressed
                    ? { ...filter, fields: {}, levels: [] }
                    : readingFilter(filter, tile.reading),
                )
              }
            >
              {tile.reading.label}
              <ReadingCount tile={tile} window={readings.window} />
            </FilterChip>
          )
        })}
    </>
  )

  return (
    <div
      className={
        inSheet
          ? "flex min-w-0 flex-col items-start gap-2"
          : // Under a finger a chip's press box is 44px, and the bar holds
            // all of it.
            "flex min-h-10 shrink-0 items-center gap-1 pr-[calc(var(--tool-inset,0.75rem)-0.25rem)] pointer-coarse:min-h-11"
      }
    >
      {inSheet ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-4 py-2 empty:hidden">
          {chips}
        </div>
      ) : (
        <ChipStrip
          bleed={false}
          oneLine
          // The chips fade out at the ends. The shaded edge of a wide table
          // showed as a dark block in the padding after the last chip.
          className="flex-1 scroll-pr-6 [mask-image:linear-gradient(to_right,transparent,black_0.75rem,black_calc(100%-1.25rem),transparent)] py-1.5 pr-6 pl-(--strip-edge) [--strip-edge:var(--tool-inset,0.75rem)]"
        >
          {chips}
        </ChipStrip>
      )}
      {onClear && (
        <Button
          size="xs"
          variant="ghost"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={onClear}
        >
          <Cross />
          Clear filters
        </Button>
      )}
    </div>
  )
}

type Window = LensReadingsState["window"]

/** What a reading's figure on a chip is over, and why a zero may not be good news. */
function readingTitle(tile: LensReadingTile, window: Window) {
  const { reading, figure } = tile
  if (!figure) return reading.hint
  if (figure.value === 0 && reading.requires) return `Logged only with ${reading.requires} set`
  const { text } = readingShown(reading, figure, window)
  return reading.figure === "per_minute"
    ? `${text} a minute over ${window.long} — ${reading.hint}`
    : `${text} in ${window.long} — ${reading.hint}`
}

/**
 * A reading's figure on its chip, in the reading's tone once it is above
 * zero: "Errors 3" in red says which three before the chip is pressed.
 */
function ReadingCount({ tile, window }: { tile: LensReadingTile; window: Window }) {
  if (!tile.figure) return null
  const { value, text } = readingShown(tile.reading, tile.figure, window)
  const tone = value > 0 ? tile.reading.tone : undefined
  return (
    <ChipCount
      className={cn(
        tone === "danger" && "text-destructive opacity-100",
        tone === "warning" && "text-warning opacity-100",
      )}
    >
      {text}
    </ChipCount>
  )
}

/**
 * Each facet's top values, one press from including one and a second
 * control from excluding it — the `UnitPicker`'s shape, because a list of
 * values to search through and pick from is what that is.
 */
function FieldsPopover({
  lens,
  lensId,
  fields,
  onFieldsChange,
  lines,
  facets,
}: {
  lens: LogLens
  lensId?: string
  fields: LogFields
  onFieldsChange: (fields: LogFields) => void
  lines?: LogLine[]
  facets?: Record<string, LogFacet>
}) {
  const [open, setOpen] = useState(false)
  const keys = lens.facets.filter((key) => key !== "level" && isFilterable(key))
  const active = keys.filter((key) => fields[key]?.length).length

  const groups = useMemo(() => {
    if (!open) return []
    return keys.map((key) => {
      if (facets?.[key]) {
        const facet = facets[key]
        return { key, values: facet.values.slice(0, TOP) as Tally[] }
      }
      return { key, values: lines ? tally(lines, key).values.slice(0, TOP) : [] }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keys is derived from the lens, which the memo already follows
  }, [open, lens, lines, facets])

  return (
    <Popover phoneTitle="Filter by field" open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <FilterChip selected={active > 0} aria-expanded={open}>
          Fields
          {active > 0 && <ChipCount>{active}</ChipCount>}
          <ChevronDown
            aria-hidden
            className={cn("size-3 transition-transform", open && "rotate-180")}
          />
        </FilterChip>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command>
          <CommandInput placeholder="Find a value…" />
          <CommandList className="max-h-96">
            <CommandEmpty>
              {lines || facets
                ? "No value by that name."
                : "Search the history to rank its values."}
            </CommandEmpty>
            {groups
              .filter((group) => group.values.length > 0)
              .map((group) => {
                const label = fieldOf(group.key).label
                return (
                  <CommandGroup key={group.key} heading={label}>
                    {group.values.map((entry) => {
                      const included = fields[group.key]?.includes(exactValue(entry.value))
                      const excluded = fields[group.key]?.includes(`!${entry.value}`)
                      const share = entry.count ? entry.errors / entry.count : 0
                      return (
                        <CommandItem
                          key={entry.value}
                          value={`${group.key} ${entry.value}`}
                          className="group"
                          onSelect={() =>
                            onFieldsChange(toggleField(fields, group.key, entry.value))
                          }
                        >
                          <Check
                            className={cn(
                              "size-3.5 shrink-0",
                              included ? "opacity-100" : "opacity-0",
                            )}
                          />
                          <span
                            className={cn(
                              "flex min-w-0 flex-1 items-center text-xs",
                              excluded && "text-faint line-through",
                            )}
                          >
                            <FieldValue
                              name={group.key}
                              value={entry.value}
                              lens={lensId}
                              plain={excluded}
                            />
                          </span>
                          {share > 0 && (
                            <span
                              className="numeric shrink-0 text-hint text-destructive"
                              title={`${grouped(entry.errors)} of them errors`}
                            >
                              {Math.round(share * 100)}%
                            </span>
                          )}
                          <span className="numeric shrink-0 text-hint text-muted-foreground">
                            {grouped(entry.count)}
                          </span>
                          <IconAction
                            reveal
                            label={`Hide lines where ${label} is ${entry.value}`}
                            className="size-6"
                            onClick={(event) => {
                              event.stopPropagation()
                              onFieldsChange(hideField(fields, group.key, entry.value))
                            }}
                          >
                            <EyeOff />
                          </IconAction>
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                )
              })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
