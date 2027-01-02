"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { FolderPlus, Layers, Warning } from "@/components/icons"
import { notify } from "@/lib/toast"
import { get, post } from "@/lib/api"
import { dedupeEvents } from "@/lib/docker-events"
import { plural } from "@/lib/format"
import { useSessionState } from "@/lib/view-state"
import type {
  ComposeStack,
  Container,
  ContainerStats,
  DockerEngineInfo,
  DockerEvent,
} from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useMetrics } from "@/hooks/use-metrics"
import { useFeedDropped } from "@/hooks/use-feed-dropped"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useConfirm } from "@/components/confirm-dialog"
import { platformName } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Page, PageContext } from "@/components/page"
import { EmptyState, ErrorState } from "@/components/state"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Status } from "@/components/status-dot"
import { Workspace } from "@/components/workspace/workspace"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { DockerIdentity } from "@/components/docker/docker-identity"
import { VerdictButton } from "@/components/verdict-button"
import { Definition } from "@/components/docker/explain"
import { Field } from "@/components/form"
import { useContainerOwners } from "@/components/docker/use-container-owners"
import {
  networkRates,
  oomKilledIds,
  recentEntries,
  type NetRate,
} from "@/components/docker/containers"
import { useStackControl } from "@/components/docker/stack-actions"
import {
  checkingStacks,
  stacksUnavailable,
  useComposeWait,
} from "@/components/docker/use-compose-jobs"
import { InventorySort } from "@/components/docker/inventory-toolbar"
import { useInventoryLayout } from "@/components/docker/use-table-room"
import { useStackChoice, type StackRow } from "@/components/docker/stack-bulk"
import { StackList } from "@/components/docker/stack-list"
import { StackToolbar } from "@/components/docker/stack-toolbar"
import {
  OWNERS_WAIT_MS,
  DEFAULT_STACK_SORT,
  declaredCount,
  declaredUp,
  matchingStacks,
  sortStacks,
  STACK_FILTER_KEYS,
  STACK_FIRST_DIR,
  STACK_KINDS,
  stackKind,
  stackLines,
  stackName,
  stackOwner,
  stackSortOf,
  publishedCount,
  type StackBucket,
  type StackKind,
  type StackLine,
  type StackSort,
  type StackSortKey,
} from "@/components/docker/stack-readings"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

const BUCKETS = new Set<string>(["running", "failing", "stopped", "finished", "undeployed"])
const KINDS = new Set<string>(STACK_KINDS)

/** How much of Docker's event log the page holds, for the kills for memory it reads. */
const EVENTS_KEPT = 200

/** Whether the keyboard is in the page's search, where Escape clears what was typed. */
function searchHasFocus() {
  return document.activeElement?.matches("[data-page-search], [data-workspace-search]") === true
}

/**
 * Every compose stack on the server: what it is, whose it is, how it is,
 * what it is using, and what can be done to it. The Containers page's shape
 * (30 Nov 2026), for stacks (9 Dec 2026, at the operator's request: "the
 * same approach … so the pages look alike, but a bit different since it's
 * stacks").
 *
 * Docker first, as the line every Docker page opens on (`DockerIdentity`):
 * the verdict beside the page's name (how many stacks are failing, which
 * narrows the list to them, or that nothing is), the host, how many stacks
 * and services run and how many ports they publish, and Create stack as the
 * one command.
 *
 * Then the list, which is the page: no band over it and no frame round it.
 * The processor, memory and recent-changes band went, as it did from the
 * Containers page (`BarReading`, since retired); what it ranked is the list's,
 * sorted by its CPU or Memory heading. Over the list, what narrows it: a
 * search, the state chips that count and narrow, and who runs the stacks.
 * In it, each stack as its deployment's mark or its services' products, its
 * name (a deployment's project, not the `jd-e111` it runs as) and whose it
 * is, its state and what is wrong or how long it has been whole, its services
 * as a strip of their states, the processor and memory its containers take
 * together, from `2xl` their network and the first port they publish, and
 * its verbs. A stack's state moves the moment Docker's does: the containers
 * are read off the socket, and the stack list is read again when one changes.
 *
 * From `xl` stacks can be chosen and deployed, restarted or stopped together
 * from a bar at the foot of the page (`useStackChoice`), which never reaches
 * the dashboard's own stack or one it has no compose file for.
 */
export function StacksTab() {
  const { can } = useAuth()
  const router = useRouter()
  const { host, snapshot } = useMetrics()

  /*
    `?stack=` opened a sheet on this page until 2026-09-21, and a container
    managed by compose linked to exactly that address. Those links outlive the
    panel, so they land on the stack.
  */
  const legacy = useSearchParams().get("stack")
  useEffect(() => {
    if (legacy) router.replace(`/docker/stacks/${encodeURIComponent(legacy)}`)
  }, [legacy, router])

  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useSessionState(STACK_FILTER_KEYS.query, "")
  const [remembered, setState] = useSessionState(STACK_FILTER_KEYS.state, "")
  const state = (BUCKETS.has(remembered) ? remembered : "") as StackBucket | ""
  const [rememberedKind, setKind] = useSessionState(STACK_FILTER_KEYS.kind, "")
  const [storedSort, setSort] = useSessionState<StackSort>(
    STACK_FILTER_KEYS.sort,
    DEFAULT_STACK_SORT,
  )
  const sort = useMemo(() => stackSortOf(storedSort), [storedSort])

  const list = usePoll(
    (signal) => get<ComposeStack[]>("/docker/stacks/", undefined, signal),
    15_000,
    [],
    { key: "/docker/stacks/", retainOnChange: true },
  )
  // The engine's name is a fact, not a reading: read once a few minutes.
  const info = usePoll<DockerEngineInfo>(
    (signal) => get<DockerEngineInfo>("/docker/info", undefined, signal),
    300_000,
  )

  const [containers, setContainers] = useState<Container[]>([])
  // Whether the containers socket has said who runs what yet: until it has,
  // a deployment's stack reads as a compose project of its own.
  const [framed, setFramed] = useState(false)
  const [ownersWaited, setOwnersWaited] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setOwnersWaited(true), OWNERS_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])
  const [stats, setStats] = useState<Record<string, ContainerStats>>({})
  const [rates, setRates] = useState<Record<string, NetRate>>({})
  const [events, setEvents] = useState<DockerEvent[]>([])
  const refreshStacks = list.refresh
  const signature = useRef("")
  const lastFrame = useRef<Record<string, ContainerStats>>({})
  // Whether the feed is arriving, as the Containers page reads it: the dots
  // breathe only while it is, and a feed gone quiet says Not updating.
  const feed = useFeedDropped({ paced: true })
  const { alive: frameArrived, opened: feedOpened, closed: feedClosed } = feed
  const onMessage = useCallback(
    (envelope: Envelope, { remembered }: { remembered: boolean }) => {
      if (envelope.type === "containers") {
        const next = envelope.data as Container[]
        setContainers(next)
        setFramed(true)
        if (!remembered) frameArrived()
        // A stack's own state is the list's to say; read it again the moment
        // a container's changes rather than up to fifteen seconds later.
        const changed = next.map((c) => `${c.id}:${c.state}:${c.health ?? ""}`).join(",")
        if (signature.current && signature.current !== changed) refreshStacks()
        signature.current = changed
      } else if (envelope.type === "stats") {
        const rows = envelope.data as ContainerStats[]
        setRates(networkRates(lastFrame.current, rows))
        lastFrame.current = Object.fromEntries(rows.map((r) => [r.id, r]))
        setStats(lastFrame.current)
        frameArrived()
      }
    },
    [refreshStacks, frameArrived],
  )
  const onClose = useCallback(() => feedClosed(), [feedClosed])
  const socket = useSocket("/docker/containers/stream", {
    onMessage,
    onOpen: feedOpened,
    onClose,
  })
  // The log's kills for memory, which a service's 137 alone cannot tell from a stop.
  const onEvents = useCallback((envelope: Envelope) => {
    if (envelope.type !== "events") return
    const batch = envelope.data as DockerEvent[]
    setEvents((previous) => dedupeEvents([...batch, ...previous]).slice(0, EVENTS_KEPT))
  }, [])
  useSocket("/docker/events/stream", { query: { kinds: "container" }, onMessage: onEvents })
  const oomKilled = useMemo(
    () => oomKilledIds(recentEntries(events), containers),
    [events, containers],
  )

  const stacks = useMemo(() => list.data ?? [], [list.data])
  const lines = useMemo(
    () => stackLines(stacks, containers, stats, oomKilled),
    [stacks, containers, stats, oomKilled],
  )

  // Who each stack belongs to: a deployment by its project, the dashboard,
  // or a compose project of its own (`useContainerOwners`, the Containers
  // page's own reading of the same containers).
  const { own, ownerFor } = useContainerOwners(containers)
  const owners = useMemo(
    () => new Map(lines.map((line) => [line.stack.name, stackOwner(line, ownerFor, own)])),
    [lines, ownerFor, own],
  )
  const ownerOf = useCallback(
    (line: StackLine) => owners.get(line.stack.name) ?? stackOwner(line, ownerFor, own),
    [owners, ownerFor, own],
  )
  const nameOf = useCallback((line: StackLine) => stackName(line, ownerOf(line)), [ownerOf])

  const counts = useMemo(() => {
    const bucket: Record<StackBucket, number> = {
      failing: 0,
      running: 0,
      stopped: 0,
      finished: 0,
      undeployed: 0,
    }
    for (const line of lines) bucket[line.bucket]++
    return bucket
  }, [lines])
  const kinds = useMemo(() => {
    const out: Record<StackKind, number> = { deployment: 0, stack: 0, dashboard: 0 }
    for (const line of lines) out[stackKind(ownerOf(line))]++
    return out
  }, [lines, ownerOf])
  // A kind that has gone since it was chosen is no filter. Before the
  // containers socket's first frame nobody is known to own a stack (every
  // deployment's reads as a compose project), so a remembered kind is held,
  // and the list waits in its ghosts, until the frame, the feed's drop or
  // `OWNERS_WAIT_MS`: dropped at once, the list showed every stack and
  // narrowed a moment later.
  const ownersPending = KINDS.has(rememberedKind) && !framed && !feed.dropped && !ownersWaited
  const kind = (
    KINDS.has(rememberedKind) &&
    (ownersPending || !list.data || kinds[rememberedKind as StackKind] > 0)
      ? rememberedKind
      : ""
  ) as StackKind | ""

  const matching = useMemo(
    () => sortStacks(matchingStacks(lines, { query, state, kind }, ownerOf), sort, nameOf),
    [lines, query, state, kind, ownerOf, sort, nameOf],
  )
  const inspection = useInspectionOrder(
    matching,
    (entry) => entry.line.stack.name,
    JSON.stringify([query, state, kind, sort]),
  )
  const visible = inspection.rows
  const rows: StackRow[] = useMemo(
    () => visible.map(({ line }) => ({ line, owner: ownerOf(line), name: nameOf(line) })),
    [visible, ownerOf, nameOf],
  )
  const matched = useMemo(
    () =>
      new Map(
        visible.flatMap((entry) => (entry.matched ? [[entry.line.stack.name, entry.matched]] : [])),
      ),
    [visible],
  )
  const listKey = [query, state, kind].join("\u0000")

  const { pending, act, actMany, waiting: jobsWaiting } = useStackControl(refreshStacks)
  // A write withdraws the list even while a bulk command is running. Keep the
  // rows and their selection in place, but only a new answer can allow a command.
  const waiting = list.error
    ? stacksUnavailable
    : list.loading || !list.data
      ? checkingStacks
      : jobsWaiting
  const { confirm, dialog } = useConfirm(list, { rows, waiting, act, pending, actMany })
  const { ref: inventoryRef, wide, maxPorts } = useInventoryLayout()
  const choice = useStackChoice({
    wide,
    rows,
    waiting,
    confirm,
    actMany,
    scope: JSON.stringify([query, state, kind]),
  })

  const openStack = useCallback(
    (name: string) => router.push(`/docker/stacks/${encodeURIComponent(name)}`),
    [router],
  )
  const toggleState = (next: StackBucket) => setState(state === next ? "" : next)
  const chooseSort = (key: StackSortKey) =>
    setSort(
      sort.key === key
        ? { key, dir: sort.dir === "asc" ? "desc" : "asc" }
        : { key, dir: STACK_FIRST_DIR[key] },
    )
  const clearFilters = () => {
    setQuery("")
    setState("")
    setKind("")
  }

  const canCreate = can("system.admin") && can("file.write")
  const createButton = canCreate && (
    <Button size="sm" onClick={() => setCreating(true)}>
      <FolderPlus className="size-4" />
      Create stack
    </Button>
  )
  const newStackDialog = (
    <NewStackDialog
      open={creating && canCreate}
      onOpenChange={setCreating}
      onCreated={(name) => {
        list.refresh()
        openStack(name)
      }}
    />
  )

  const loaded = list.data !== undefined && !ownersPending
  const wait = useComposeWait(loaded && can("system.admin") ? waiting : undefined)
  const failed = list.data === undefined ? list.error : undefined
  const running = lines.filter((line) => line.stack.running > 0).length
  // The services the files declare: a leftover container is said on its row, not counted here.
  const services = lines.reduce((n, line) => n + declaredCount(line), 0)
  const up = lines.reduce((n, line) => n + declaredUp(line), 0)
  const published = publishedCount(lines)

  return (
    <Workspace
      name="Stacks"
      refresh={list.refresh}
      escape={() => {
        if (choice.busy) return true
        if (query && searchHasFocus()) {
          setQuery("")
          return true
        }
        if (choice.chosen && choice.chosen.size > 0) {
          choice.clear()
          return true
        }
        if (query) {
          setQuery("")
          return true
        }
        // The kind narrows within a state, so it lets go first.
        if (kind) {
          setKind("")
          return true
        }
        if (state) {
          setState("")
          return true
        }
        return false
      }}
      commands={[
        {
          id: "failing",
          label: state === "failing" ? "Show every stack" : "Show failing stacks",
          run: () => toggleState("failing"),
        },
        ...choice.commands,
      ]}
    >
      <Page rise {...inspection.bindings}>
        <PageContext eyebrow="Docker" title="Stacks" />

        <DockerIdentity
          page="Stacks"
          version={info.data?.ServerVersion}
          host={host ?? undefined}
          hostDetail={host?.platform ? platformName(host) : undefined}
          state={
            counts.failing > 0 ? (
              <VerdictButton pressed={state === "failing"} onPress={() => toggleState("failing")}>
                <Status tone="danger" label={`${plural(counts.failing, "stack")} failing`} />
              </VerdictButton>
            ) : stacks.length > 0 ? (
              <Status tone="running" label="Nothing failing" />
            ) : undefined
          }
          facts={
            failed ? undefined : !loaded ? (
              <TextShimmer>Reading the stacks…</TextShimmer>
            ) : stacks.length === 0 ? (
              <span>No stacks deployed</span>
            ) : (
              <>
                {wait}
                <Fact className="numeric">
                  {running} of {plural(stacks.length, "stack")} running
                </Fact>
                <Fact className="numeric">
                  {up} of {plural(services, "service")} up
                </Fact>
                {published > 0 && (
                  <Fact className="numeric max-sm:hidden">
                    {plural(published, "port")} published
                  </Fact>
                )}
              </>
            )
          }
          // On a server with none, the empty state offers it.
          command={failed || (loaded && stacks.length === 0) ? undefined : createButton}
        />

        {failed ? (
          <ErrorState error={failed} what="the stacks" onRetry={list.refresh} />
        ) : loaded && stacks.length === 0 ? (
          <EmptyState
            icon={Layers}
            title="No compose stacks found"
            description={
              <>
                A <Definition name="stack">stack</Definition> is a directory with a compose file in
                it. The dashboard finds them by the labels compose puts on the containers it
                creates, and by looking under the configured compose directories.
              </>
            }
            action={createButton}
          />
        ) : (
          // No frame and no title: the page is the list, and the identity line
          // above names it.
          <section ref={inventoryRef} aria-label="Every stack" className="min-w-0 space-y-4">
            <StackToolbar
              sort={
                !wide && (
                  <InventorySort
                    order={sort}
                    labels={{ name: "Stack", state: "State", cpu: "CPU", memory: "Memory" }}
                    onSort={chooseSort}
                  />
                )
              }
              query={query}
              onQuery={setQuery}
              counts={counts}
              state={state}
              onState={setState}
              kinds={kinds}
              kind={kind}
              onKind={setKind}
              connection={socket.state}
              stale={loaded && feed.dropped}
              shown={visible.length}
              total={stacks.length}
              loaded={loaded}
              onClear={clearFilters}
            />
            {loaded && visible.length === 0 ? (
              <EmptyState
                icon={Warning}
                title="Nothing matches those filters"
                description="Clear the search, or look under a different state."
                className="my-4"
                action={
                  <Button size="sm" variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <StackList
                maxPorts={maxPorts}
                wide={wide}
                key={listKey}
                rows={rows}
                loading={!loaded}
                sort={sort}
                onSort={chooseSort}
                pending={pending}
                waiting={waiting}
                confirm={confirm}
                act={act}
                onOpen={openStack}
                rates={rates}
                hostMemory={snapshot?.memory.total}
                live={feed.flowing}
                matched={matched}
                chosen={choice.chosen}
                onChoose={choice.choose}
              />
            )}
          </section>
        )}

        {choice.bar}
        {dialog}
        {newStackDialog}
      </Page>
    </Workspace>
  )
}

/**
 * A new stack is a directory and a compose file — nothing more, which is the
 * point. It is created with a working starter file rather than an empty one,
 * because the format is exactly the part somebody new does not know, and a
 * blank editor is the least useful thing to hand them.
 */
function NewStackDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (name: string) => void
}) {
  const [name, setName] = useState("")
  const [dir, setDir] = useState("")
  const [busy, setBusy] = useState(false)
  const form = useId()
  const sending = useRef(false)
  const stack = name.trim()
  const invalid =
    stack && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(stack)
      ? "Start with a lower-case letter or digit. Use up to 64 lower-case letters, digits, dashes or underscores."
      : undefined

  const create = async () => {
    if (sending.current || !stack || invalid) return
    sending.current = true
    setBusy(true)
    try {
      const res = await post<{ name: string; dir: string }>("/docker/stacks/", {
        name: stack,
        dir: dir.trim() || undefined,
      })
      notify.success(`${res.name} created`, { description: res.dir })
      onOpenChange(false)
      onCreated(res.name)
      setName("")
      setDir("")
    } catch (err) {
      notify.error("Could not create the stack", err)
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      title="Create stack"
      description="Creates a directory with a starter compose.yaml file. Nothing runs until you bring the stack up."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={busy || !stack || !!invalid} pending={busy}>
            Create
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void create()
        }}
      >
        <Field
          label="Name"
          htmlFor="stack-name"
          error={invalid}
          hint="Lower-case letters, digits, dashes and underscores. Compose uses it to name the containers and the network it creates."
        >
          <Input
            id="stack-name"
            value={name}
            disabled={busy}
            spellCheck={false}
            placeholder="my-app"
            required
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Directory"
          htmlFor="stack-dir"
          hint="Leave empty to create a folder named after the stack under the first configured Compose directory. A custom path must be under a configured Compose directory."
        >
          <Input
            id="stack-dir"
            value={dir}
            disabled={busy}
            spellCheck={false}
            className="font-id text-xs"
            placeholder="Optional"
            onChange={(e) => setDir(e.target.value)}
          />
        </Field>
      </form>
    </Modal>
  )
}
