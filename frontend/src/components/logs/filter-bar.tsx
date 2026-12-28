"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { IconAction } from "@/components/icon-action"
import { Check, ChevronDown, Cross, MagnifyingGlass, SettingsSliders } from "@/components/icons"
import { cn } from "@/lib/utils"
import { useBelow } from "@/lib/breakpoints"
import { bytes, grouped } from "@/lib/format"
import type { LogJournalUnit, LogSource } from "@/lib/types"
import {
  LEVEL_DOT,
  LEVEL_HINT,
  LEVEL_LABEL,
  LOG_LEVELS,
  fieldsOf,
  withFieldTokens,
  type LogLevel,
} from "@/lib/log/filter"
import { LENS_CHOICES, lensFor } from "@/lib/log/lenses"
import type { LogFilterState, LogMode } from "@/components/logs/types"
import { ChipCount, FilterChip } from "@/components/chips"
import { Field, OptionList, OptionRow } from "@/components/form"
import { Segments } from "@/components/segments"
import { SidePanel } from "@/components/side-panel"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Select, SelectItem } from "@/components/ui/select"
import { useLogSize } from "@/components/logs/use-log-size"

const CONTEXT_CHOICES = [0, 2, 5, 10].map((lines) => ({
  value: String(lines),
  label: lines === 0 ? "None" : `±${lines}`,
}))

// Which workspace "/" belongs to. A page can show two logs at once — a
// deployment's output beside its proxy's — and one keydown listener per
// search box meant the key focused whichever box registered last, not the
// pane the reader was in. The pane pressed or focused last owns it, and the
// first one mounted until then.
const panes: string[] = []
let activePane: string | null = null

/** Called by a workspace on any press or focus inside it. */
export function claimPane(id: string) {
  activePane = id
}

function ownsSlash(id: string) {
  const owner = activePane && panes.includes(activePane) ? activePane : panes[0]
  return owner === id
}

// Match controls, Clear and Search take different shares of the field.
// Measure the input's own text area, including when only the font changes.
function useFilterHint(hint: string, short: string) {
  const ref = useRef<HTMLInputElement>(null)
  const [placeholder, setPlaceholder] = useState(short)
  useLayoutEffect(() => {
    const field = ref.current!
    const canvas = document.createElement("canvas").getContext("2d")
    if (!canvas) return
    const measure = () => {
      const style = getComputedStyle(field)
      const width =
        field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      const fits = (text: string) => Math.ceil(canvas.measureText(text).width) + 2 <= width
      setPlaceholder(fits(hint) ? hint : fits(short) ? short : short.split(" ")[0])
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(field)
    document.fonts.addEventListener("loadingdone", measure)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener("loadingdone", measure)
    }
  }, [hint, short])
  return [ref, placeholder] as const
}

/**
 * One filter for both questions.
 *
 * Live and Search used to be the same box meaning two things: the page had a
 * server-side grep with an Apply button *and* a client-side one inside the
 * pane, and neither said which lines it was actually looking at. There is one
 * filter here, it means the same thing in both modes, and switching modes keeps
 * it — because "these errors are scrolling past, when did they start" is one
 * thought, not two forms.
 *
 * The bar is one row of controls that share one face: the search field with
 * its two switches and its Search inside the field's own edge, the unit, the
 * window, and Options. It used to be four kinds of control in a row — a brand
 * Search button standing alone, a filled select, a ghost More, and two bare
 * glyphs at the end of the field that read as a keyboard hint ("/") and a
 * letter ("B") — so nothing said which of them did what. Options is a popover
 * now rather than a row that opened under the bar and pushed the lines down,
 * and what it holds is drawn in the filter row while it is set, so a
 * narrowing behind it is never out of sight.
 */
export function FilterBar({
  mode,
  short,
  phoneFilters,
  filter,
  onFilterChange,
  onSubmit,
  searching,
  source,
  units,
  unit,
  onUnitChange,
  window: timeWindow,
  context,
  onContextChange,
  archives,
  onArchivesChange,
  boot,
  onBootChange,
  paneId,
  fieldKeys,
  lens,
  pageLens,
  detectedLens,
  onLensChange,
}: {
  mode: LogMode
  /** Share one line with the mode and time window on a rotated phone. */
  short?: boolean
  /** On the full phone workbench the lens choices and Options share one sheet. */
  phoneFilters?: React.ReactElement
  filter: LogFilterState
  onFilterChange: (filter: LogFilterState) => void
  /** Enter, or Search: with the filter as it stands once `key:value` words became fields. */
  onSubmit: (filter: LogFilterState) => void
  searching: boolean
  source: LogSource | null
  units: LogJournalUnit[]
  unit: string
  onUnitChange: (unit: string) => void
  /** The time window control, where the reading on screen has one. */
  window?: React.ReactNode
  context: number
  onContextChange: (value: number) => void
  archives: boolean
  onArchivesChange: (value: boolean) => void
  boot: boolean
  onBootChange: (value: boolean) => void
  /** The workspace this bar belongs to, for "/" (`claimPane`). */
  paneId?: string
  /** The keys a `key:value` word in the search box may name. */
  fieldKeys?: ReadonlySet<string>
  /** The lens the reader forced: "" for the detected one, "none" for none. */
  lens?: string
  /**
   * The lens the page reads its source through, which is where the pane
   * starts rather than a setting the reader changed: Options does not count it.
   */
  pageLens?: string
  /** The lens the source was detected as, for the Auto choice's words. */
  detectedLens?: string
  /** Offers "Read as" when set. */
  onLensChange?: (lens: string) => void
}) {
  const [open, setOpen] = useState(false)
  // The exclusion as Options opened on it: closed with another, History and
  // Insights ask again, as Enter in the field does.
  const [excludeAtOpen, setExcludeAtOpen] = useState(filter.exclude)
  const { measure, width } = useLogSize()
  const narrow = useBelow("md")
  const inlineMatch = (!phoneFilters || (short && !narrow)) && width >= 19
  const hint =
    mode === "live"
      ? "Filter the stream · Enter searches history"
      : fieldKeys?.size
        ? "Search words, or a field like user:postgres"
        : "Search this log's history"
  const [queryRef, placeholder] = useFilterHint(
    hint,
    mode === "live" ? "Filter entries" : "Search logs",
  )

  // "/" is the search key everywhere a log is read; without it the operator's
  // hand leaves the keyboard for every narrowing.
  useEffect(() => {
    const id = paneId ?? ""
    panes.push(id)
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const typing =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && ownsSlash(id)) {
        e.preventDefault()
        queryRef.current?.focus()
        queryRef.current?.select()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("keydown", onKey)
      panes.splice(panes.indexOf(id), 1)
      if (activePane === id) activePane = null
    }
  }, [paneId, queryRef])

  const set = (patch: Partial<LogFilterState>) => onFilterChange({ ...filter, ...patch })
  const submit = () => {
    const next = fieldKeys ? withFieldTokens(filter, fieldKeys) : filter
    if (next !== filter) onFilterChange(next)
    onSubmit(next)
  }
  const isJournal = source?.kind === "journal"
  const hasArchives = (source?.archives ?? 0) > 0
  // History and Insights both read a window of the file; Live reads its end.
  const windowed = mode === "search" || mode === "insights"
  // What is set and applies to the reading on screen: context lines are
  // History's, the rotated files a window's.
  const optionCount =
    (filter.exclude ? 1 : 0) +
    (context > 0 && mode === "search" ? 1 : 0) +
    (archives && hasArchives && windowed ? 1 : 0) +
    (boot && isJournal ? 1 : 0) +
    (onLensChange && (lens ?? "") !== (pageLens ?? "") ? 1 : 0)
  const detected = lensFor(detectedLens)?.label

  const matches = Number(filter.regex) + Number(!filter.ignoreCase)
  const inOptions = optionCount + (inlineMatch ? 0 : matches)
  const filterCount =
    optionCount + filter.levels.length + Object.keys(fieldsOf(filter)).length + matches
  const changeOpen = (next: boolean) => {
    if (next) setExcludeAtOpen(filter.exclude)
    else if (windowed && filter.exclude !== excludeAtOpen) submit()
    setOpen(next)
  }
  const unitPicker = isJournal && units.length > 0 && (
    <UnitPicker units={units} value={unit} onChange={onUnitChange} />
  )
  const options = (
    <>
      <Field label="Hide lines containing" htmlFor="log-exclude">
        <Input
          id="log-exclude"
          value={filter.exclude}
          onChange={(e) => set({ exclude: e.target.value })}
          placeholder="e.g. /healthz"
          className={phoneFilters ? undefined : "h-8 text-body"}
        />
      </Field>

      {mode === "search" && (
        <Field label="Lines around each match" group>
          <Segments
            label="Context lines"
            value={String(context)}
            onChange={(value) => onContextChange(Number(value))}
            options={CONTEXT_CHOICES}
            size={phoneFilters ? "field" : "sm"}
            fill
          />
        </Field>
      )}

      {onLensChange && (
        <Field label="Read as" htmlFor="log-read-as">
          <Select
            value={lens || "auto"}
            onValueChange={(v) => onLensChange(v === "auto" ? "" : v)}
            id="log-read-as"
            size="sm"
            className="w-full"
            aria-label="Read as"
          >
            <SelectItem value="auto" hint={detected ? `detected ${detected}` : undefined}>
              Auto
            </SelectItem>
            {LENS_CHOICES.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {choice.label}
              </SelectItem>
            ))}
            <SelectItem value="none" hint="the text as written">
              None
            </SelectItem>
          </Select>
        </Field>
      )}

      {!inlineMatch || (windowed && hasArchives) || isJournal ? (
        <OptionList className="border-t border-hairline pt-3">
          {!inlineMatch && (
            <>
              <OptionRow
                title="Regular expression"
                hint="Use RE2 syntax"
                checked={filter.regex}
                onCheckedChange={(regex) => set({ regex })}
              />
              <OptionRow
                title="Match case"
                checked={!filter.ignoreCase}
                onCheckedChange={(match) => set({ ignoreCase: !match })}
              />
            </>
          )}
          {windowed && hasArchives && (
            <OptionRow
              checked={archives}
              onCheckedChange={onArchivesChange}
              title={`Include ${source?.archives} rotated ${source?.archives === 1 ? "file" : "files"}`}
              hint={`${bytes(source?.archiveBytes)} of older lines`}
            />
          )}
          {isJournal && (
            <OptionRow
              checked={boot}
              onCheckedChange={onBootChange}
              title="This boot only"
              hint="Everything since the machine came up"
            />
          )}
        </OptionList>
      ) : null}
    </>
  )

  return (
    <div
      className={cn(
        "scroll-affordance flex shrink-0 items-center gap-2 border-b border-hairline px-3 @max-3xs/logs:compact-toolbar @max-3xs/logs:flex-nowrap @max-3xs/logs:overflow-x-auto",
        short ? "min-w-0 flex-1 border-b-0 px-0" : phoneFilters ? "py-1.5" : "flex-wrap py-2",
      )}
    >
      <form
        className={cn(
          "flex flex-1",
          phoneFilters
            ? "min-w-0 @max-3xs/logs:min-w-60"
            : "min-w-[min(100%,18rem)] basis-80 @max-3xs/logs:min-w-[14rem]",
        )}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {measure}
        <InputGroup className={phoneFilters ? "sm:h-11" : "sm:h-8"}>
          {!((phoneFilters || width < 22) && windowed) && (
            <InputGroupAddon className="border-r-0 pr-0">
              <MagnifyingGlass />
            </InputGroupAddon>
          )}
          <InputGroupInput
            ref={queryRef}
            data-workspace-search
            value={filter.q}
            onChange={(e) => set({ q: e.target.value })}
            aria-label={mode === "live" ? "Filter the stream" : "Search this log's history"}
            aria-description={hint}
            placeholder={placeholder}
            className={phoneFilters ? undefined : "sm:text-body"}
          />
          {filter.q && (
            <InputGroupAddon align="inline-end" className="border-l-0 px-1 pointer-coarse:px-1.5">
              <IconAction
                type="button"
                size="icon-xs"
                variant="ghost"
                className="[&_svg:not([class*='size-'])]:size-3"
                label="Clear the search"
                onClick={() => {
                  set({ q: "" })
                  queryRef.current?.focus()
                }}
              >
                <Cross />
              </IconAction>
            </InputGroupAddon>
          )}
          {(inlineMatch || windowed) && (
            <InputGroupAddon align="inline-end" className="gap-0 p-0">
              {inlineMatch && (
                <>
                  <MatchToggle
                    active={filter.regex}
                    onClick={() => set({ regex: !filter.regex })}
                    glyph=".*"
                    label="Regular expression"
                    hint="Read the search as a regular expression (RE2, the one the server runs)"
                  />
                  <MatchToggle
                    active={!filter.ignoreCase}
                    onClick={() => set({ ignoreCase: !filter.ignoreCase })}
                    glyph="Aa"
                    label="Match case"
                    hint="Match upper and lower case exactly"
                  />
                </>
              )}
              {windowed && (
                <InputGroupButton
                  type="submit"
                  variant="default"
                  pending={searching}
                  className="gap-1.5 px-3 font-medium pointer-coarse:min-w-11"
                >
                  {phoneFilters || width < 22 ? (
                    <>
                      <MagnifyingGlass />
                      <span className="sr-only">Search</span>
                    </>
                  ) : (
                    "Search"
                  )}
                </InputGroupButton>
              )}
            </InputGroupAddon>
          )}
        </InputGroup>
      </form>

      {phoneFilters ? (
        <>
          <Button
            variant="outline"
            size="sm"
            className="h-11"
            aria-label="Filters"
            aria-description={filterCount ? `${filterCount} active` : undefined}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => changeOpen(true)}
          >
            Filters
            {filterCount > 0 && <ChipCount className="text-signal">{filterCount}</ChipCount>}
          </Button>
          <SidePanel
            open={open}
            onOpenChange={changeOpen}
            title="Filters"
            size="sm"
            initialFocus="body"
            footer={<Button onClick={() => changeOpen(false)}>Done</Button>}
          >
            <div className="space-y-4">
              {unitPicker}
              {phoneFilters}
              {options}
            </div>
          </SidePanel>
        </>
      ) : (
        <>
          {unitPicker}
          {timeWindow}
          <Popover open={open} onOpenChange={changeOpen}>
            <PopoverTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0 gap-1.5 px-2.5 font-normal"
                aria-label="Options"
              >
                <SettingsSliders className="size-3.5 text-muted-foreground" />
                {/* On a phone the word goes and the glyph and count stay: the bar
                is the field over the window and this. */}
                <span className="text-body max-sm:sr-only">Options</span>
                {inOptions > 0 && (
                  <ChipCount className="text-signal opacity-100">{inOptions}</ChipCount>
                )}
                <ChevronDown
                  aria-hidden
                  className="size-3.5 text-muted-foreground transition-transform in-data-[state=open]:rotate-180"
                />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 space-y-4 p-4">
              {options}
            </PopoverContent>
          </Popover>
        </>
      )}
    </div>
  )
}

/**
 * The levels the reading on screen holds, and any the reader chose, as
 * chips: the request record's class chips (`ClassChips`), which name only
 * the classes the window has. The six were drawn whatever the log held, so a
 * log that writes no levels opened on five empty chips and an "other".
 */
export function presentLevels(filter: LogFilterState, counts: Record<string, number>) {
  const present = LOG_LEVELS.filter(
    (level) => (counts[level] ?? 0) > 0 || filter.levels.includes(level),
  )
  // Lines with no level are every line of a log that writes none: a chip
  // that narrows to all of them narrows nothing.
  return present.length === 1 && present[0] === "unknown" && filter.levels.length === 0
    ? []
    : present
}

/**
 * Which levels are shown, with how many of each there are.
 *
 * The chips carry the counts, so one group answers both "what am I looking
 * at" and "show me only the bad ones". Each is keyed by its level's dot — the
 * colour the level column and the histogram draw it in — and a count above
 * zero takes that colour too, so "error 238" is red before it is read. They
 * lead the filter row, with the questions the lens asks after them, so every
 * narrowing is in one row rather than split across the chart.
 *
 * Only the levels present are drawn (`presentLevels`). The counts are of the
 * lines the filter lets through, so choosing error leaves error — and the
 * chosen chip is the one way back, as the record's method chips are.
 */
export function LevelChips({
  filter,
  onFilterChange,
  counts,
  wrap,
}: {
  filter: LogFilterState
  onFilterChange: (filter: LogFilterState) => void
  counts: Record<string, number>
  wrap?: boolean
}) {
  const toggle = (level: LogLevel) =>
    onFilterChange({
      ...filter,
      levels: filter.levels.includes(level)
        ? filter.levels.filter((l) => l !== level)
        : [...filter.levels, level],
    })
  const levels = presentLevels(filter, counts)
  if (levels.length === 0) return null

  return (
    <div
      className={
        wrap ? "flex flex-wrap items-center gap-x-2 gap-y-4" : "flex shrink-0 items-center gap-1"
      }
      role="group"
      aria-label="Levels"
    >
      {levels.map((level) => {
        const on = filter.levels.includes(level)
        return (
          <Tooltip key={level}>
            <TooltipTrigger asChild>
              <FilterChip selected={on} onClick={() => toggle(level)}>
                <span aria-hidden className={cn("size-1.5 rounded-full", LEVEL_DOT[level])} />
                {LEVEL_LABEL[level]}
                {counts[level] > 0 && (
                  <ChipCount className={cn(COUNT_TONE[level], COUNT_TONE[level] && "opacity-100")}>
                    {grouped(counts[level])}
                  </ChipCount>
                )}
              </FilterChip>
            </TooltipTrigger>
            <TooltipContent>{LEVEL_HINT[level]}</TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}

const COUNT_TONE: Partial<Record<LogLevel, string>> = {
  critical: "text-destructive",
  error: "text-destructive",
  warn: "text-warning",
}

/**
 * A switch on how the words are matched, inside the field's edge: the
 * editors' own `.*` and `Aa`, which a reader of logs already knows, rather
 * than a slash that read as the `/` shortcut's hint and a glyph that read as
 * a "B". On, it takes the pressed ground and the brand ink, `InputGroupToggle`'s
 * selection.
 */
function MatchToggle({
  active,
  onClick,
  glyph,
  label,
  hint,
}: {
  active: boolean
  onClick: () => void
  glyph: string
  label: string
  hint: string
}) {
  return (
    <IconAction
      type="button"
      size="icon"
      label={label}
      tooltip={hint}
      aria-pressed={active}
      onClick={onClick}
      className="h-full rounded-none font-mono text-hint text-muted-foreground focus-ring-inset hover:text-foreground aria-pressed:text-brand aria-[pressed=false]:hover:bg-accent"
    >
      {glyph}
    </IconAction>
  )
}

/**
 * The journal is one source with a thousand faces, so the unit lives here
 * rather than as a thousand rows in the source rail. It is searchable because
 * a host has hundreds of units and nobody scrolls to `systemd-resolved`.
 */
function UnitPicker({
  units,
  value,
  onChange,
}: {
  units: LogJournalUnit[]
  value: string
  onChange: (unit: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="w-48 justify-between font-normal"
          aria-label="Unit"
        >
          <span className="truncate text-body">{value || "Every unit"}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <Command>
          <CommandInput placeholder="Find a unit…" />
          <CommandList>
            <CommandEmpty>No unit by that name.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="every unit"
                onSelect={() => {
                  onChange("")
                  setOpen(false)
                }}
              >
                <Check className={cn("size-3.5", value ? "opacity-0" : "opacity-100")} />
                Every unit
              </CommandItem>
              {units.map((u) => (
                <CommandItem
                  key={u.name}
                  value={`${u.name} ${u.description}`}
                  onSelect={() => {
                    onChange(u.name)
                    setOpen(false)
                  }}
                >
                  <Check
                    className={cn("size-3.5", value === u.name ? "opacity-100" : "opacity-0")}
                  />
                  <span className="min-w-0 flex-1 truncate">{u.name}</span>
                  <span className="shrink-0 text-micro text-muted-foreground">{u.active}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
