"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import {
  Box,
  ChevronRight,
  Clock,
  CodeBracket,
  Copy,
  Database,
  FolderClosed,
  Gauge,
  GitTag,
  Hash,
  Heart,
  Layers,
  Linked,
  NetworkDevice,
  Servers,
  SettingsSliders,
  type Icon,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { copyText } from "@/lib/clipboard"
import { plural } from "@/lib/format"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"
import { Button } from "@/components/ui/button"
import { LoadingRows } from "@/components/loading"
import { Panel } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
import { Section } from "@/components/section"
import { EmptyNote, ErrorState } from "@/components/state"
import { CODE } from "@/components/code"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { RevealCredentialsButton } from "@/components/docker/docker-configuration"
import {
  CONTAINER_INSPECT,
  EVERYTHING,
  IMAGE_SUMMARY,
  MASK,
  NETWORK_SUMMARY,
  SUMMARY,
  filterJson,
  inspectSections,
  leaves,
  openingSection,
  sizeOf,
  stringKind,
  NETWORK_INSPECT,
  VOLUME_INSPECT,
  type InspectScheme,
  type InspectSection,
  type Json,
} from "@/components/docker/inspect"

/** Each section as the thing it describes, the way the rest of the page draws them. */
const GLYPH: Record<string, Icon> = {
  [SUMMARY]: Box,
  // An image's own fields are its names (tags, digests); its layers are GraphDriver's.
  [IMAGE_SUMMARY]: GitTag,
  RootFS: Hash,
  Metadata: Clock,
  Config: SettingsSliders,
  State: Heart,
  HostConfig: Servers,
  NetworkSettings: NetworkDevice,
  Mounts: FolderClosed,
  GraphDriver: Layers,
  [VOLUME_INSPECT.summary]: Database,
  Options: SettingsSliders,
  Labels: GitTag,
  [EVERYTHING]: CodeBracket,
}

/** A network's sections, drawn as the network page draws each. */
const NETWORK_GLYPH: Record<string, Icon> = {
  [NETWORK_SUMMARY]: NetworkDevice,
  IPAM: Hash,
  Containers: Box,
  Options: SettingsSliders,
  Labels: GitTag,
  Status: Gauge,
  ConfigFrom: Linked,
  [EVERYTHING]: CodeBracket,
}

/**
 * The Engine's raw inspect document, integrated at the foot of a Docker
 * resource's Configuration view instead of behind a top-of-page Settings /
 * Inspect segmented switcher.
 *
 * It stays quiet until asked for (or opened directly via `?tab=inspect`),
 * then expands into a framed inspector with its own section list, filter,
 * independent credential reveal and masked copy — so the operator can read
 * the structured settings above and verify any raw Engine field below on the
 * same page.
 */
export function DockerInspectSection({
  open,
  onOpenChange,
  scrollOnOpen = false,
  doc,
  loading = false,
  error,
  onRetry,
  hidden = 0,
  canReveal = true,
  revealed,
  onToggleReveal,
  scheme = CONTAINER_INSPECT,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Scroll into view when opened directly from a `?tab=inspect` address. */
  scrollOnOpen?: boolean
  /** The inspect document, already masked unless `revealed` is true. */
  doc?: Record<string, Json>
  loading?: boolean
  error?: Error
  onRetry?: () => void
  /** How many credential-like values are masked in the inspect document. */
  hidden?: number
  /** Below an administrator the server has already withheld secrets. */
  canReveal?: boolean
  revealed: boolean
  onToggleReveal: () => void
  scheme?: InspectScheme
}) {
  const [query, setQuery] = useState("")
  const [section, setSection] = useState<string>()
  const containerRef = useRef<HTMLDivElement>(null)
  const scrolled = useRef(false)

  useEffect(() => {
    if (!open || !scrollOnOpen || scrolled.current) return
    scrolled.current = true
    requestAnimationFrame(() =>
      scrollIntoViewRespectingMotion(containerRef.current, { block: "start" }),
    )
  }, [open, scrollOnOpen])

  const sections = useMemo(() => (doc ? inspectSections(doc, scheme) : []), [doc, scheme])

  return (
    <div ref={containerRef} data-slot="docker-inspect-section">
      <Section
        title="Docker inspect"
        count={sections.length > 0 ? plural(sections.length, "section") : undefined}
        actions={
          <Button
            size="xs"
            variant="outline"
            aria-expanded={open}
            onClick={() => onOpenChange(!open)}
          >
            {open ? "Close" : "Inspect"}
          </Button>
        }
      >
        {open ? (
          error && !doc ? (
            <ErrorState retryable error={error} onRetry={onRetry} />
          ) : loading || !doc ? (
            <Panel framed data-slot="docker-inspect" className="p-4">
              <LoadingRows rows={5} />
            </Panel>
          ) : (
            <InspectPanel
              doc={doc}
              sections={sections}
              scheme={scheme}
              query={query}
              onQueryChange={setQuery}
              picked={section}
              onPick={setSection}
              hidden={hidden}
              canReveal={canReveal}
              revealed={revealed}
              onToggleReveal={onToggleReveal}
            />
          )
        ) : null}
      </Section>
    </div>
  )
}

function InspectPanel({
  sections,
  scheme,
  query,
  onQueryChange,
  picked,
  onPick,
  hidden,
  canReveal,
  revealed,
  onToggleReveal,
}: {
  doc: Record<string, Json>
  sections: InspectSection[]
  scheme: InspectScheme
  query: string
  onQueryChange: (query: string) => void
  picked?: string
  onPick: (key: string) => void
  hidden: number
  canReveal: boolean
  revealed: boolean
  onToggleReveal: () => void
}) {
  const glyphs = scheme === NETWORK_INSPECT ? NETWORK_GLYPH : GLYPH
  const opening = openingSection(sections, scheme)
  const current =
    sections.find((section) => section.key === picked) ??
    sections.find((section) => section.key === opening)!
  const filtering = query.trim() !== ""
  const narrowed = filterJson(current.value, query)
  const found = (section: InspectSection) =>
    filtering ? leaves(filterJson(section.value, query)) : undefined
  const masked = !revealed && hidden > 0

  return (
    <Panel framed data-slot="docker-inspect" className="@container/inspect">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-hairline bg-background px-3 py-2">
        <Select value={current.key} onValueChange={onPick}>
          <SelectTrigger size="sm" aria-label="Section" className="min-w-0 @2xl/inspect:hidden">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sections.map((section) => (
              <SelectItem key={section.key} value={section.key}>
                {section.label}
                {filtering && ` (${found(section)})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <SearchInput
          dense
          clearable
          clearLabel="Clear the inspect filter"
          stopEscape
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Filter fields and values"
          aria-label="Filter the inspect document"
          containerClassName="min-w-0 flex-1 max-sm:order-last max-sm:basis-full sm:max-w-60"
        />
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className="numeric text-hint text-muted-foreground">
            {filtering
              ? `${leaves(narrowed)} found`
              : `${sizeOf(current.value)} ${sizeOf(current.value) === 1 ? "field" : "fields"}`}
          </span>
          {canReveal && (
            <RevealCredentialsButton
              hidden={hidden}
              revealed={revealed}
              onToggle={onToggleReveal}
            />
          )}
          {/* Copies what is on screen, masked included: a raw inspect pasted
              into a ticket is the other way these values get away. */}
          <Button
            size="xs"
            variant="ghost"
            disabled={narrowed === undefined}
            className="shrink-0"
            onClick={() =>
              void copyText(
                JSON.stringify(narrowed ?? null, null, 2),
                masked ? "Copied, credentials masked" : "Copied",
              )
            }
          >
            <Copy className="size-3" />
            Copy
          </Button>
        </span>
      </div>

      <div className="flex h-[26rem] min-h-0 sm:h-[32rem]">
        <nav
          aria-label="Sections of the inspect document"
          className="flex h-full w-44 shrink-0 flex-col gap-1 overflow-y-auto border-r border-hairline bg-background p-2 @max-2xl/inspect:hidden"
        >
          {sections.map((section) => (
            <SectionButton
              key={section.key}
              section={section}
              selected={section.key === current.key}
              found={found(section)}
              glyph={glyphs[section.key] ?? Hash}
              onSelect={() => onPick(section.key)}
            />
          ))}
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-ground">
          <div className="hidden min-h-9 shrink-0 items-center gap-2 border-b border-hairline bg-background px-4 py-1.5 @2xl/inspect:flex">
            <span className="truncate text-body font-medium">{current.label}</span>
            {current.hint && (
              <span className="min-w-0 truncate text-hint text-muted-foreground">
                {current.hint}
              </span>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto px-4 py-3 font-mono text-xs leading-relaxed">
            {narrowed === undefined ? (
              <EmptyNote className="font-sans">
                Nothing in {current.label} matches &ldquo;{query.trim()}&rdquo;.
              </EmptyNote>
            ) : (
              <JsonInspector
                // A section of its own folds afresh: what was opened in one is
                // no guide to what is wanted in the next.
                key={current.key}
                value={narrowed}
                openDepth={current.key === EVERYTHING ? 1 : 2}
                forced={filtering}
              />
            )}
          </div>
        </div>
      </div>
    </Panel>
  )
}

/** One section on the rail, one line: its glyph, its name and how many fields; what it holds on hover. */
function SectionButton({
  section,
  selected,
  found,
  glyph: Glyph,
  onSelect,
}: {
  section: InspectSection
  selected: boolean
  /** Under a filter, how many values in it still match. */
  found?: number
  glyph: Icon
  onSelect: () => void
}) {
  const count = found ?? sizeOf(section.value)
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      title={section.hint}
      className={cn(
        "flex h-8 w-full min-w-0 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-left focus-ring-inset transition-colors",
        selected ? "bg-accent" : "hover:bg-row-hover",
      )}
    >
      <Glyph
        aria-hidden
        className={cn("size-4 shrink-0", selected ? "text-brand" : "text-muted-foreground")}
      />
      {/* A section the filter emptied steps back to the faint ink, never by opacity. */}
      <span
        className={cn("min-w-0 flex-1 truncate text-body font-medium", found === 0 && "text-faint")}
      >
        {section.label}
      </span>
      <span className="numeric shrink-0 text-hint text-muted-foreground">{count}</span>
    </button>
  )
}

/**
 * A value as JSON, coloured by what each part is and folding where it nests.
 * Every object and list at `openDepth` or deeper starts folded to its size —
 * HostConfig's device lists and ulimits are rarely the question — and a
 * filter opens everything it kept, since what it kept is what was asked for.
 */
function JsonInspector({
  value,
  openDepth,
  forced,
}: {
  value: Json
  openDepth: number
  forced: boolean
}) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const fold = (path: string, open: boolean) => setToggled((held) => ({ ...held, [path]: open }))
  if (value === null || typeof value !== "object") return <Scalar value={value} />
  return (
    <ul className="pl-4">
      <Entries
        value={value}
        path=""
        depth={0}
        openDepth={openDepth}
        forced={forced}
        toggled={toggled}
        onFold={fold}
      />
    </ul>
  )
}

type Folding = {
  depth: number
  openDepth: number
  forced: boolean
  toggled: Record<string, boolean>
  onFold: (path: string, open: boolean) => void
}

function Entries({
  value,
  path,
  ...folding
}: { value: Json[] | { [key: string]: Json }; path: string } & Folding) {
  const named = !Array.isArray(value)
  const entries: [string, Json][] = Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value)
  return entries.map(([key, child], index) => (
    <Entry
      key={key}
      name={named ? key : undefined}
      value={child}
      path={`${path}/${key}`}
      last={index === entries.length - 1}
      {...folding}
    />
  ))
}

function Entry({
  name,
  value,
  path,
  last,
  depth,
  openDepth,
  forced,
  toggled,
  onFold,
}: {
  /** An object's key; a list's items have none. */
  name?: string
  value: Json
  path: string
  last: boolean
} & Folding) {
  const label = name !== undefined && (
    <>
      <span className={CODE.key}>&quot;{name}&quot;</span>
      <span className={CODE.punct}>: </span>
    </>
  )
  const comma = !last && <span className={CODE.punct}>,</span>
  const size = value !== null && typeof value === "object" ? sizeOf(value) : 0

  if (value === null || typeof value !== "object" || size === 0) {
    return (
      <li className="break-all whitespace-pre-wrap">
        {label}
        {value !== null && typeof value === "object" ? (
          <span className={CODE.punct}>{Array.isArray(value) ? "[]" : "{}"}</span>
        ) : (
          <Scalar value={value} />
        )}
        {comma}
      </li>
    )
  }

  const list = Array.isArray(value)
  const open = forced || (toggled[path] ?? depth < openDepth)
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onFold(path, !open)}
        className="-ml-4 inline-flex max-w-full items-baseline rounded-sm text-left focus-ring transition-colors hover:bg-row-hover"
      >
        <span aria-hidden className="flex w-4 shrink-0 justify-center self-center">
          <ChevronRight
            className={cn("size-3 text-muted-foreground transition-transform", open && "rotate-90")}
          />
        </span>
        <span className="min-w-0 break-all">
          {label}
          <span className={CODE.punct}>{list ? "[" : "{"}</span>
          {!open && (
            <>
              <span className="text-muted-foreground"> … </span>
              <span className={CODE.punct}>{list ? "]" : "}"}</span>
              {comma}
              <span className="ml-2 font-sans text-hint text-faint">
                {size} {list ? (size === 1 ? "item" : "items") : size === 1 ? "key" : "keys"}
              </span>
            </>
          )}
        </span>
      </button>
      {open && (
        <>
          {/* The hairline down the left is the fold's extent, so a long
              object's closing brace is found by following it. */}
          <ul className="ml-1.5 border-l border-hairline pl-[9px]">
            <Entries
              value={value}
              path={path}
              depth={depth + 1}
              openDepth={openDepth}
              forced={forced}
              toggled={toggled}
              onFold={onFold}
            />
          </ul>
          <span className={CODE.punct}>{list ? "]" : "}"}</span>
          {comma}
        </>
      )}
    </li>
  )
}

/**
 * A plain value in its hue: a string by what it is, a number in the number's,
 * true, false and null as literals. A masked credential steps back, so the
 * dots are not read as a value.
 */
function Scalar({ value }: { value: string | number | boolean | null }) {
  if (typeof value === "string") {
    const kind = stringKind(value)
    return (
      <span
        className={cn(
          value.includes(MASK)
            ? "text-muted-foreground"
            : kind === "path"
              ? CODE.path
              : kind === "digest"
                ? CODE.digest
                : CODE.string,
        )}
      >
        {JSON.stringify(value)}
      </span>
    )
  }
  if (typeof value === "number") return <span className={CODE.number}>{String(value)}</span>
  return <span className={CODE.literal}>{String(value)}</span>
}
