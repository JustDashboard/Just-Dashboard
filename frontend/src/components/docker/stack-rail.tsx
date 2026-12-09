"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Layers } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, percent, plural } from "@/lib/format"
import type { ComposeStack, Container, ContainerStats } from "@/lib/types"
import { useSearchParams } from "next/navigation"
import { useSessionState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { ProductLogo } from "@/components/product-logo"
import { StatusDot } from "@/components/status-dot"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { Rail, RailFigures, RailLine, RailName, RailRow, railInk } from "@/components/rail"
import {
  DEFAULT_STACK_SORT,
  OWNERS_WAIT_MS,
  matchingStacks,
  sortStacks,
  STACK_FILTER_KEYS,
  STACK_KINDS,
  STACK_SORT_WORDS,
  stackKind,
  stackLines,
  stackName,
  stackOwner,
  stackSortOf,
  type StackBucket,
  type StackKind,
  type StackLine,
  type StackSort,
} from "@/components/docker/stack-readings"
import { oomKilledIds } from "@/components/docker/containers"
import { useContainerOwners } from "@/components/docker/use-container-owners"
import { stackProducts, stateWords } from "@/components/docker/stack-row"
import { stackLabel } from "@/components/docker/stack-state"

const BUCKETS = new Set<string>(["running", "failing", "stopped", "undeployed"])
const KINDS = new Set<string>(STACK_KINDS)

const BUCKET_WORDS: Record<StackBucket, string> = {
  running: "running",
  failing: "failing",
  stopped: "stopped",
  undeployed: "not deployed",
}

const KIND_WORDS: Record<StackKind, string> = {
  deployment: "deployments",
  stack: "compose projects",
  dashboard: "this dashboard",
}

/**
 * The stacks, at the list's cadence. Shared by its key, so the rail reads the
 * same answer, and the same failure, as the hook that orders it, with one
 * request between them.
 */
function useStacks() {
  return usePoll(
    (signal) => get<ComposeStack[]>("/docker/stacks/", undefined, signal),
    15_000,
    [],
    { key: "/docker/stacks/" },
  )
}

/**
 * The Stacks list, read for the rail beside one stack: the search, the state
 * chip, the kind and the order the list was left on (they are its
 * session's), the stacks at the list's cadence and their sums from the
 * containers socket, each named as the list names it.
 */
export function useStackRail() {
  const [query, setQuery] = useSessionState(STACK_FILTER_KEYS.query, "")
  const [remembered, setState] = useSessionState(STACK_FILTER_KEYS.state, "")
  const state = (BUCKETS.has(remembered) ? remembered : "") as StackBucket | ""
  const [rememberedKind, setKind] = useSessionState(STACK_FILTER_KEYS.kind, "")
  const [storedSort] = useSessionState<StackSort>(STACK_FILTER_KEYS.sort, DEFAULT_STACK_SORT)
  const sort = useMemo(() => stackSortOf(storedSort), [storedSort])
  const list = useStacks()
  const [containers, setContainers] = useState<Container[]>([])
  const [stats, setStats] = useState<Record<string, ContainerStats>>({})
  // Whether the containers socket has said who runs what yet, or given up:
  // until then a deployment's stack reads as a compose project of its own.
  const [framed, setFramed] = useState(false)
  const [ownersWaited, setOwnersWaited] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setOwnersWaited(true), OWNERS_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])
  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type === "containers") {
      setContainers(envelope.data as Container[])
      setFramed(true)
    } else if (envelope.type === "stats") {
      const rows = envelope.data as ContainerStats[]
      setStats(Object.fromEntries(rows.map((r) => [r.id, r])))
    }
  }, [])
  const onClose = useCallback(() => setOwnersWaited(true), [])
  useSocket("/docker/containers/stream", { onMessage, onClose })

  // Docker's own verdict on the listing: the list reads the event log too.
  const oomKilled = useMemo(() => oomKilledIds([], containers), [containers])
  const lines = useMemo(
    () => stackLines(list.data ?? [], containers, stats, oomKilled),
    [list.data, containers, stats, oomKilled],
  )
  const { own, ownerFor } = useContainerOwners(containers)
  const ownerOf = useCallback((line: StackLine) => stackOwner(line, ownerFor, own), [ownerFor, own])
  const nameOf = useCallback((line: StackLine) => stackName(line, ownerOf(line)), [ownerOf])
  // A kind with no stack left in it is no filter, as on the list. Before the
  // containers' first frame (or the socket's close, or `OWNERS_WAIT_MS`) a
  // remembered kind is held and the column waits in its ghosts, as the list
  // does: dropped at once, it showed every stack and narrowed a moment later.
  const ownersPending = KINDS.has(rememberedKind) && !framed && !ownersWaited
  const kind = (
    KINDS.has(rememberedKind) &&
    (ownersPending || lines.some((line) => stackKind(ownerOf(line)) === rememberedKind))
      ? rememberedKind
      : ""
  ) as StackKind | ""
  const matching = useMemo(
    () =>
      sortStacks(matchingStacks(lines, { query, state, kind }, ownerOf), sort, nameOf).map(
        (entry) => entry.line,
      ),
    [lines, query, state, kind, ownerOf, sort, nameOf],
  )
  const inspection = useInspectionOrder(
    matching,
    (line) => line.stack.name,
    JSON.stringify([query, state, kind, sort]),
  )
  const narrowedBy = [state && BUCKET_WORDS[state], kind && KIND_WORDS[kind]].filter(Boolean)
  // A list that failed says so in the column, not in its caption.
  const caption =
    !list.data || ownersPending
      ? list.error
        ? undefined
        : "Reading the stacks…"
      : narrowedBy.length > 0 || query.trim()
        ? `${matching.length} of ${lines.length}${narrowedBy.map((word) => ` · ${word}`).join("")}`
        : `${plural(lines.length, "stack")} · ${STACK_SORT_WORDS[sort.key][sort.dir]}`
  return {
    all: lines,
    nameOf,
    rows: ownersPending ? [] : inspection.rows,
    bindings: inspection.bindings,
    loading: (list.loading && !list.data) || ownersPending,
    error: list.data ? undefined : list.error,
    refresh: list.refresh,
    query,
    setQuery,
    filtered: state !== "" || kind !== "",
    clearFilters: () => {
      setState("")
      setKind("")
    },
    caption,
  }
}

/**
 * The Stacks list, folded into a column beside the stack it opened: its
 * search, its state chip and its order, so the next stack is one press away.
 * Each row is the stack as the product it mostly is with its state as a dot
 * in the logo's corner, its name, how much of it is up and, while it runs,
 * what its containers take together; the one on screen is filled.
 *
 * The column is the shared `Rail`; this file is where the list comes from,
 * and the stack's row. A list that could not be read says so in place of the
 * rows, with a way to ask again, rather than "No stack matches."
 */
export function StackRail({
  rows,
  current,
  currentRow,
  loading,
  error,
  onRetry,
  query,
  onQuery,
  filtered,
  onClearFilters,
  caption,
  onOpen,
  nameOf = (line) => line.stack.name,
  bindings,
  className,
}: {
  rows: StackLine[]
  /** What the list calls a stack: a deployment by its project's name (`useStackRail`). */
  nameOf?: (line: StackLine) => string
  current: string
  /** The stack on screen, drawn first when the list does not hold it. */
  currentRow?: StackLine
  loading: boolean
  /** The list's failure; read from the shared list when the page does not pass it. */
  error?: Error
  onRetry?: () => void
  query: string
  onQuery: (value: string) => void
  filtered: boolean
  onClearFilters: () => void
  caption?: string
  onOpen?: (name: string) => void
  bindings: React.HTMLAttributes<HTMLElement>
  className?: string
}) {
  const list = useStacks()
  const tab = useSearchParams().get("tab")
  return (
    <Rail
      slot="stack-rail"
      label="Stacks"
      search={{ placeholder: "Stack, service or image", query, onQuery }}
      rows={rows}
      keyOf={(line) => line.stack.name}
      current={(line) => line.stack.name === current}
      pinned={currentRow}
      row={(line, on) => (
        <StackRow
          line={line}
          name={nameOf(line)}
          current={on}
          href={stackHref(line.stack.name, tab)}
          onOpen={onOpen}
        />
      )}
      loading={loading}
      error={error ?? (list.data ? undefined : list.error)}
      onRetry={onRetry ?? list.refresh}
      empty="No stack matches."
      filtered={filtered}
      onClearFilters={onClearFilters}
      caption={caption}
      bindings={bindings}
      className={className}
    />
  )
}

/** A stack's page, on the view the one on screen is showing. */
function stackHref(name: string, tab: string | null) {
  const path = `/docker/stacks/${encodeURIComponent(name)}`
  return tab ? `${path}?tab=${encodeURIComponent(tab)}` : path
}

function StackRow({
  line,
  name,
  current,
  href,
  onOpen,
}: {
  line: StackLine
  name: string
  current: boolean
  href: string
  onOpen?: (name: string) => void
}) {
  const { stack } = line
  const words = stateWords(line)
  const failing = line.bucket === "failing"
  const tone = words.tone
  return (
    <RailRow
      item={`stack:${stack.name}`}
      name={name}
      title={stack.workingDir || undefined}
      current={current}
      href={href}
      onOpen={onOpen && (() => onOpen(stack.name))}
      mark={
        <ProductLogo
          id={stackProducts(stack)[0]}
          size="sm"
          fallback={Layers}
          className="size-7 rounded-md [&_img]:size-4"
        />
      }
      dot={<StatusDot tone={tone} className="size-1.5" />}
      end={
        stack.running > 0 &&
        line.measured && (
          <RailFigures top={percent(line.cpu)} bottom={line.memory ? bytes(line.memory) : "—"} />
        )
      }
    >
      <RailName current={current}>{name}</RailName>
      <RailLine className="numeric" ink={railInk(tone)}>
        {failing
          ? `${words.short} · failing`
          : stack.state === "running" || !stack.deployed
            ? words.short
            : `${stackLabel(stack.state).toLowerCase()} · ${words.short}`}
      </RailLine>
    </RailRow>
  )
}
