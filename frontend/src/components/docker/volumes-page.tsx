"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { Database, Plus, Trash, Warning } from "@/components/icons"
import { get, post } from "@/lib/api"
import { bytes, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { BackupResourceReport, Container, VolumeDetail } from "@/lib/types"
import { useSessionState, useViewState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useConfirm } from "@/components/confirm-dialog"
import { DockerIdentity, useDockerHost, VerdictButton } from "@/components/docker/docker-identity"
import { FormNote } from "@/components/form"
import { Definition } from "@/components/docker/explain"
import { useVolumeVerbs } from "@/components/docker/volume-actions"
import { useVolumeChoice } from "@/components/docker/volume-bulk"
import { VolumeList } from "@/components/docker/volume-list"
import { VolumeToolbar } from "@/components/docker/volume-toolbar"
import {
  FIRST_DIRECTION,
  VOLUME_FILTER_KEYS,
  backupOf,
  holderHue,
  holders as holdersOf,
  inShow,
  pruneGroups,
  pruneShare,
  pruneSurprise,
  sizeReading,
  visibleVolumes,
  volumeHref,
  withLiveStates,
  type Backup,
  type Show,
  type SortKey,
  type Standing,
  type VolumeSort,
} from "@/components/docker/volumes"
import { Fact } from "@/components/fact-line"
import { Modal } from "@/components/modal"
import { Page, PageContext } from "@/components/page"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { containerProduct } from "@/components/product-logo"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { VerbMenu } from "@/components/verbs"
import { Workspace } from "@/components/workspace/workspace"
import { useBreakpoint } from "@/lib/breakpoints"

const SHOWS = new Set<string>(["all", "running", "stopped", "unmounted", "prunable", "unprotected"])

/** Whether the keyboard is in the page's search, where Escape clears what was typed. */
function searchHasFocus() {
  return document.activeElement?.matches("[data-page-search], [data-workspace-search]") === true
}

/**
 * Every volume on this server: what it keeps, who holds it, what mounts it,
 * whether a backup covers it, how big it is, and what can be done to it. The
 * Containers page's shape (30 Nov 2026), for storage (10 Dec 2026, at the
 * operator's request: "the same approach … so the pages look alike, but a bit
 * different since it's the volumes page", with more colour).
 *
 * Docker first, as the line every Docker page opens on (`DockerIdentity`): the
 * verdict beside the page's name (how many volumes nothing mounts, which a
 * reclaim deletes, a press narrowing the list to them, or that none are), the
 * host, how many volumes and the bytes in them, how many are mounted and how
 * many a backup job covers, and Create volume as the one command.
 *
 * Then the list, which is the page: no band over it and no frame round it.
 * The Held by and Mounts band went, as it did from the Containers page
 * (`BarReading` is leaving): who holds the most is the list sorted by Size and
 * narrowed by the holder menu, and where each volume stands is its chips. Over
 * the list, what narrows it, and Reclaim, the prune, named by the bytes it
 * gives back. In it, each volume as the product it keeps or its holder's hue,
 * its name and who holds it, the containers mounting it, where it stands in
 * its colour over its backup, its size and its verbs. A container's state
 * moves the moment Docker's does: the containers are read off the socket.
 *
 * From `xl` volumes can be chosen and backed up or deleted together, from a
 * bar at the foot of the page (`useVolumeChoice`), which never sends Docker a
 * volume a container mounts.
 */
export function VolumesPage() {
  const { can } = useAuth()
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const host = useDockerHost()
  // Room on the toolbar's search line for Reclaim: below `lg` the column (a
  // tablet with the sidebar open) wraps it onto a line of its own.
  const roomy = useBreakpoint("lg")
  // Kept under names a volume's page reads too: its rail is this list, narrowed
  // and ordered the way it was left.
  const [query, setQuery] = useSessionState(VOLUME_FILTER_KEYS.query, "")
  const [rememberedShow, setShow] = useViewState<Show>(VOLUME_FILTER_KEYS.show, "all")
  const show = (SHOWS.has(rememberedShow) ? rememberedShow : "all") as Show
  // The band that set a standing is gone; one left from before it went would
  // narrow the list with nothing on the page to say so.
  const [only, setOnly] = useSessionState<Standing | "">(VOLUME_FILTER_KEYS.standing, "")
  useEffect(() => {
    if (only) setOnly("")
  }, [only, setOnly])
  const [holder, setHolder] = useSessionState(VOLUME_FILTER_KEYS.holder, "")
  const [sort, setSort] = useViewState<VolumeSort>(VOLUME_FILTER_KEYS.sort, {
    key: "size",
    desc: true,
  })
  const [creating, setCreating] = useState(false)
  const [pruning, setPruning] = useState(false)
  const [live, setLive] = useState<Container[]>()

  const list = usePoll(
    (signal) => get<VolumeDetail[]>("/docker/volumes/", undefined, signal),
    30_000,
  )
  /*
   * Whether a job covers each volume, as the Backups page counts it. Discovery
   * walks every module and can take seconds, and the answer moves when a job
   * is written or runs, so it is asked for rarely; a reader the route refuses
   * simply gets no backup line.
   */
  const coverage = usePoll(
    (signal) => get<BackupResourceReport>("/backups/resources", undefined, signal),
    5 * 60_000,
  )
  const engine = usePoll(
    (signal) => get<{ serverVersion?: string }>("/docker/ping", undefined, signal),
    0,
  ).data

  // Container state from the socket the Containers page reads, so a dot here
  // changes the moment Docker's does rather than at the next poll of the list.
  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type === "containers") setLive(envelope.data as Container[])
  }, [])
  useSocket("/docker/containers/stream", { onMessage })

  const states = useMemo(() => new Map((live ?? []).map((c) => [c.id, c.state])), [live])
  const productOf = useMemo(
    () => new Map((live ?? []).map((c) => [c.id, containerProduct(c)])),
    [live],
  )
  const volumes = useMemo(() => withLiveStates(list.data ?? [], states), [list.data, states])
  const backups = useMemo(() => {
    const map = new Map<string, Backup>()
    for (const resource of coverage.data?.resources ?? []) {
      if (resource.kind !== "volume") continue
      const backup = backupOf(resource)
      if (backup) map.set(resource.id, backup)
    }
    return map
  }, [coverage.data])
  // A remembered "Not backed up" waits for the coverage it filters by rather
  // than drawing an empty list until the Backups page answers.
  const showing = show === "unprotected" && !coverage.data ? "all" : show
  const holders = useMemo(() => holdersOf(volumes), [volumes])
  // A holder that has gone since it was chosen is no filter.
  const holderFilter = !list.data || holders.some((each) => each.key === holder) ? holder : ""

  const matching = useMemo(
    () =>
      visibleVolumes(volumes, {
        query,
        show: showing,
        standing: "",
        holder: holderFilter,
        sort,
        backups,
      }),
    [volumes, query, showing, holderFilter, sort, backups],
  )
  const inspection = useInspectionOrder(
    matching,
    (volume) => volume.name,
    JSON.stringify([query, showing, holderFilter, sort]),
  )
  const visible = inspection.rows
  const listKey = [query, showing, holderFilter].join("\u0000")

  const refreshList = list.refresh
  const refreshCoverage = coverage.refresh
  const refresh = useCallback(() => {
    refreshList()
    refreshCoverage()
  }, [refreshList, refreshCoverage])

  const share = pruneShare(volumes)
  const stored = volumes.reduce((sum, v) => sum + Math.max(v.size, 0), 0)
  const mounted = volumes.filter((v) => v.usedBy.length > 0).length
  const covered = volumes.filter((v) => backups.get(v.name)?.state === "protected").length
  const counts = useMemo(() => {
    const out = {} as Record<Show, number>
    for (const each of SHOWS) {
      out[each as Show] = volumes.filter((v) => inShow(v, each as Show, backups.get(v.name))).length
    }
    return out
  }, [volumes, backups])

  const { verbsFor, removing } = useVolumeVerbs({
    confirm,
    backupOf: (name) => backups.get(name),
    onRemoved: refresh,
  })

  const choice = useVolumeChoice({
    volumes,
    backups,
    confirm,
    onDeleted: refresh,
    scope: JSON.stringify([query, showing, holderFilter]),
  })
  const inFlight = useMemo(() => {
    const names = new Set(choice.deleting)
    if (removing) names.add(removing)
    return names
  }, [choice.deleting, removing])

  /**
   * The list is read again before the confirmation opens, so what it names is
   * what nothing mounts now rather than half a minute ago. Docker still
   * decides when the prune runs, so what it actually deleted is compared with
   * what was named, and a difference is said rather than left to be found.
   */
  const reclaim = async () => {
    let fresh: VolumeDetail[]
    try {
      fresh = await get<VolumeDetail[]>("/docker/volumes/")
    } catch (err) {
      notify.error("Could not read the volumes", err)
      return
    }
    list.refresh()
    const named = pruneShare(fresh)
    if (named.volumes.length === 0) {
      notify.info("Nothing to reclaim: a container mounts every volume")
      return
    }
    confirm({
      title: named.size > 0 ? `Reclaim ${bytes(named.size)}` : "Reclaim unused volumes",
      confirmLabel: `Delete ${plural(named.volumes.length, "volume")}`,
      workingLabel: "Deleting unused volumes…",
      description: (
        <>
          <p className="text-destructive">
            Deletes {plural(named.volumes.length, "volume")}
            {named.size > 0 && <> and the {bytes(named.size)} in them</>}, permanently:
          </p>
          <ReclaimList volumes={named.volumes} />
          <p>
            Each is a local volume no container mounts, running or stopped — Docker&apos;s own
            meaning of unused. A volume a stopped container holds is kept.
            {named.volumes.some((v) => v.labels["com.docker.compose.project"]) &&
              " The ones under a stack's name are what it left when it was taken down: deploying it again would start it empty."}
          </p>
          <p className="text-muted-foreground">
            Docker decides as the prune runs: a volume unmounted after this list was read goes too,
            and the result names it.
          </p>
        </>
      ),
      action: async (phrase) => {
        setPruning(true)
        try {
          const rep = await post<{ spaceReclaimed: number; items: string[] }>(
            "/docker/volumes/prune",
            undefined,
            { confirm: phrase },
          )
          const { extra, kept } = pruneSurprise(
            named.volumes.map((v) => v.name),
            rep.items,
          )
          const done = `Deleted ${plural(rep.items.length, "volume")}, reclaimed ${bytes(rep.spaceReclaimed)}`
          const said = [
            extra.length > 0 &&
              `Not on the list, and deleted because nothing mounted ${extra.length === 1 ? "it" : "them"} by then: ${extra.join(", ")}.`,
            kept.length > 0 &&
              `Kept because a container mounted ${kept.length === 1 ? "it" : "them"} by then: ${kept.join(", ")}.`,
          ].filter(Boolean)
          const description = said.length > 0 ? said.join(" ") : undefined
          if (extra.length > 0) notify.warning(done, { description })
          else notify.success(done, { description })
          refresh()
        } finally {
          setPruning(false)
        }
        return "reported"
      },
    })
  }

  const chooseSort = (key: SortKey) =>
    setSort((current) =>
      current.key === key ? { key, desc: !current.desc } : { key, desc: FIRST_DIRECTION[key] },
    )
  const toggleShow = (next: Show) => setShow(show === next ? "all" : next)
  const clearFilters = () => {
    setQuery("")
    setShow("all")
    setHolder("")
  }

  const loaded = list.data !== undefined
  const failed = !loaded && list.error !== undefined
  const narrowed = query.trim() !== "" || showing !== "all" || holderFilter !== ""
  const canReclaim = can("destructive")
  const createButton = can("service.control") && (
    <Button size="sm" onClick={() => setCreating(true)}>
      <Plus className="size-4" />
      Create volume
    </Button>
  )

  return (
    <Workspace
      name="Volumes"
      refresh={refresh}
      escape={() => {
        // A Delete under way holds what it was started on.
        if (choice.busy) return true
        // Escape in the search, with words in it, takes the words first.
        if (query && searchHasFocus()) {
          setQuery("")
          return true
        }
        // What is chosen lets go before any filter does.
        if (choice.chosen && choice.chosen.size > 0) {
          choice.clear()
          return true
        }
        if (query) {
          setQuery("")
          return true
        }
        // The holder narrows within a state, so it lets go first.
        if (holderFilter) {
          setHolder("")
          return true
        }
        if (show !== "all") {
          setShow("all")
          return true
        }
        return false
      }}
      commands={[
        {
          id: "unused",
          label: show === "prunable" ? "Show every volume" : "Show unused volumes",
          run: () => toggleShow("prunable"),
        },
        ...(canReclaim && share.volumes.length > 0 && !pruning
          ? [
              {
                id: "reclaim",
                label:
                  share.size > 0
                    ? `Reclaim ${bytes(share.size)} from unused volumes`
                    : "Delete unused volumes",
                run: () => void reclaim(),
              },
            ]
          : []),
        ...choice.commands,
      ]}
    >
      <Page rise {...inspection.bindings}>
        {dialog}
        <PageContext eyebrow="Docker" title="Volumes" />

        <DockerIdentity
          page="Volumes"
          version={engine?.serverVersion}
          host={host}
          state={
            share.volumes.length > 0 ? (
              <VerdictButton
                pressed={showing === "prunable"}
                onPress={() => toggleShow("prunable")}
              >
                <Status
                  verdict="warning"
                  label={`${plural(share.volumes.length, "unused volume")}${share.size > 0 ? ` · ${bytes(share.size)}` : ""}`}
                />
              </VerdictButton>
            ) : loaded && volumes.length > 0 ? (
              <Status verdict="ok" label="Nothing unused" />
            ) : undefined
          }
          command={loaded && volumes.length === 0 ? undefined : createButton}
          // Below `lg` the toolbar has no room on its search line for Reclaim,
          // so it is behind the line's menu there, where a destructive verb goes.
          menu={
            !roomy &&
            canReclaim &&
            share.volumes.length > 0 && (
              <VerbMenu
                label="More actions for the volumes"
                verbs={[
                  {
                    key: "reclaim",
                    label: share.size > 0 ? `Reclaim ${bytes(share.size)}` : "Reclaim",
                    icon: Trash,
                    danger: true,
                    disabled: pruning,
                    run: () => void reclaim(),
                  },
                ]}
              />
            )
          }
          // One line, left off from the end where it has no room
          // (`DockerIdentity`): how many first, the backups last. Nothing before
          // the list: a fact that held the line open drew a stray dot of its own.
          facts={
            !loaded || failed ? undefined : (
              <>
                <Fact className="numeric font-medium text-foreground">
                  {plural(volumes.length, "volume")}
                </Fact>
                <Fact className="numeric">{bytes(stored)} stored</Fact>
                <Fact className="numeric max-sm:hidden">{mounted} mounted</Fact>
                {coverage.data && (
                  <Fact className="numeric max-sm:hidden">
                    {covered} of {volumes.length} backed up
                  </Fact>
                )}
              </>
            )
          }
        />

        {loaded && volumes.length === 0 ? (
          <EmptyState
            icon={Database}
            title="No volumes on this server"
            description={
              <>
                A <Definition name="volume">volume</Definition> is storage Docker manages, kept
                outside a container so it survives being recreated.
              </>
            }
            action={createButton}
          />
        ) : (
          // No frame and no title: the page is the list, and the identity line
          // above names it. The toolbar and the rows are one block, so they sit
          // closer than the page's sections do.
          <section aria-label="Every volume" className="min-w-0 space-y-4">
            <VolumeToolbar
              query={query}
              onQuery={setQuery}
              counts={counts}
              show={showing}
              onShow={toggleShow}
              holders={holders}
              holder={holderFilter}
              onHolder={setHolder}
              shown={visible.length}
              total={volumes.length}
              loaded={loaded}
              reclaim={
                canReclaim
                  ? {
                      volumes: share.volumes.length,
                      size: share.size,
                      busy: pruning,
                      onReclaim: () => void reclaim(),
                    }
                  : undefined
              }
              onClear={clearFilters}
            />
            {failed ? (
              <ErrorState
                error={list.error ?? new Error("Docker did not answer")}
                what="the volumes"
                onRetry={list.refresh}
              />
            ) : loaded && visible.length === 0 ? (
              <EmptyState
                icon={narrowed ? Warning : Database}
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
              <VolumeList
                key={listKey}
                rows={visible}
                loading={!loaded}
                sort={sort}
                onSort={chooseSort}
                productOf={productOf}
                backups={backups}
                removing={inFlight}
                verbs={verbsFor}
                onOpen={(name) => router.push(volumeHref(name))}
                onHolder={(key) => setHolder(holderFilter === key ? "" : key)}
                chosen={choice.chosen}
                onChoose={choice.choose}
              />
            )}
          </section>
        )}

        {choice.bar}
        <NewVolumeDialog open={creating} onOpenChange={setCreating} onCreated={refresh} />
      </Page>
    </Workspace>
  )
}

/**
 * What a reclaim deletes, by whose it was: each stack that left volumes behind
 * in its lane hue with what it left, then the rest, each volume with its size.
 */
function ReclaimList({ volumes }: { volumes: VolumeDetail[] }) {
  const groups = pruneGroups(volumes)
  return (
    <ul className="max-h-56 space-y-2 overflow-auto text-xs">
      {groups.map((group) => (
        <li key={group.holder.key} className="space-y-0.5">
          {/* Every group under a heading, so the names line up down the list. */}
          {group.holder.kind === "stack" ? (
            <p className="flex items-center gap-1.5 font-medium">
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: holderHue(group.holder) }}
              />
              <span style={{ color: holderHue(group.holder) }}>{group.holder.name}</span>
              <span className="font-normal text-muted-foreground">
                left {plural(group.volumes.length, "volume")} when it was taken down
              </span>
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: holderHue(group.holder) }}
              />
              {group.volumes.length === 1 ? "No stack names it" : "No stack names them"}
            </p>
          )}
          <ul className="space-y-0.5 font-mono">
            {group.volumes.map((v) => {
              const size = sizeReading(v)
              return (
                <li
                  key={v.name}
                  data-slot="reclaim-volume"
                  className="flex min-w-0 justify-between gap-3 pl-3"
                >
                  <span className="truncate">{v.name}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {size.bytes !== undefined ? bytes(size.bytes) : size.word}
                  </span>
                </li>
              )
            })}
          </ul>
        </li>
      ))}
    </ul>
  )
}

function NewVolumeDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: () => void
}) {
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)

  const create = async () => {
    setBusy(true)
    try {
      await post("/docker/volumes/", { name })
      notify.success(`${name} created`)
      onCreated()
      onOpenChange(false)
      setName("")
    } catch (err) {
      notify.error("Could not create the volume", err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      size="sm"
      title="Create volume"
      description="Storage Docker manages, ready to mount into a container. Empty until something writes to it."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={create} disabled={busy || !name.trim()} pending={busy}>
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-1.5">
        <Label htmlFor="volume-name" className="text-xs">
          Name
        </Label>
        <Input
          id="volume-name"
          value={name}
          spellCheck={false}
          className="font-mono"
          placeholder="my-app-data"
          onChange={(e) => setName(e.target.value)}
          // Not while the first press is still being answered: Enter twice
          // made the volume and then failed making it again.
          onKeyDown={(e) => e.key === "Enter" && name.trim() && !busy && create()}
        />
        <FormNote>
          Name it after what will be in it. Volumes outlive the containers that use them, and in six
          months the name is all you will have to go on.
        </FormNote>
      </div>
    </Modal>
  )
}
