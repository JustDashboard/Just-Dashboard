"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { Database, Plus, Warning } from "@/components/icons"
import { get, post } from "@/lib/api"
import { bytes, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { BackupResourceReport, Container, VolumeDetail } from "@/lib/types"
import { useSessionState, useViewState } from "@/lib/view-state"
import { useBreakpoint } from "@/lib/breakpoints"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useConfirm } from "@/components/confirm-dialog"
import { DockerIdentity, useDockerHost } from "@/components/docker/docker-identity"
import { VerdictButton } from "@/components/verdict-button"
import { FormNote } from "@/components/form"
import { Definition } from "@/components/docker/explain"
import { useVolumeReclaim, useVolumeVerbs } from "@/components/docker/volume-actions"
import { InventorySort } from "@/components/docker/inventory-toolbar"
import { useInventoryLayout } from "@/components/docker/use-table-room"
import { useVolumeChoice } from "@/components/docker/volume-bulk"
import { VolumeList } from "@/components/docker/volume-list"
import { VolumeToolbar, type VolumeView } from "@/components/docker/volume-toolbar"
import { useOwnersWait, useVolumeOwners } from "@/components/docker/use-volume-owners"
import {
  DEFAULT_VOLUME_SORT,
  FIRST_DIRECTION,
  VOLUME_FILTER_KEYS,
  backupOf,
  groupByOwner,
  holderInForce,
  inShow,
  ownerShares,
  pruneShare,
  storedIn,
  visibleVolumes,
  volumeHref,
  withLiveStates,
  type Backup,
  type Show,
  type SortKey,
  type VolumeSort,
} from "@/components/docker/volumes"
import { useInspectionOrder } from "@/components/procs/inspection-order"
import { Fact } from "@/components/fact-line"
import { Modal } from "@/components/modal"
import { Page, PageContext } from "@/components/page"
import { containerProduct } from "@/components/product-logo"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Workspace } from "@/components/workspace/workspace"

const SHOWS = new Set<string>(["running", "stopped", "unmounted", "prunable", "unprotected"])
const VIEWS = new Set<string>(["list", "holders"])

/** Whether the keyboard is in the page's search, where Escape clears what was typed. */
function searchHasFocus() {
  return document.activeElement?.matches("[data-page-search], [data-workspace-search]") === true
}

/**
 * Every volume on this server: what it is, whose it is, what mounts it, where
 * it stands, how much it holds, and what can be done to it. The Containers
 * page's shape (30 Nov 2026), for storage (10 Dec 2026, at the operator's
 * request: "the same approach … so the pages look alike but a bit different
 * since it's the volumes page", keeping the reclaim and integrating it
 * better).
 *
 * Docker first, as the line every Docker page opens on (`DockerIdentity`):
 * the verdict beside the page's name (how many volumes a prune would delete,
 * which narrows the list to them, or that it would delete nothing), the host,
 * how many volumes there are and what they hold, how many are mounted and how
 * many a backup covers, and Create volume as the one command.
 *
 * Then the list, which is the page: no band over it and no frame round it.
 * The Held by and Mounts band went, as the Containers page's did
 * (`BarReading`, since retired): who holds the most is the holder menu and the
 * list cut by holder, with each holder's bytes; where each volume stands is
 * the chips. Each row is the product whose data the volume holds, its name and
 * whose it is (a deployment by its project's name), the containers that mount
 * it and where, where it stands and its backup, and its size.
 *
 * The reclaim is the list's own verb now, not a band's: Reclaim stands at the
 * toolbar's far end with what it frees on its face, its rows are marked in the
 * list while it is pointed at, the verdict and the Reclaimable chip narrow to
 * them, and from `xl` the volumes nothing mounts can be chosen and deleted
 * together (`useVolumeChoice`), the reclaim done by hand.
 */
export function VolumesPage() {
  const { can } = useAuth()
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const host = useDockerHost()
  // Kept for the session, so coming back from a volume's page finds the list
  // narrowed and ordered the way it was left.
  const [query, setQuery] = useSessionState(VOLUME_FILTER_KEYS.query, "")
  const [remembered, setShow] = useViewState<Show>(VOLUME_FILTER_KEYS.show, "all")
  const [holder, setHolder] = useSessionState(VOLUME_FILTER_KEYS.holder, "")
  const [sort, setSort] = useViewState<VolumeSort>(VOLUME_FILTER_KEYS.sort, DEFAULT_VOLUME_SORT)
  const [rememberedView, setView] = useSessionState<string>(VOLUME_FILTER_KEYS.view, "list")
  // Below `md` there is no control for it, so a By holder remembered from a
  // wider window is not a list cut into groups with no way back.
  const { ref: inventoryRef, wide, rem } = useInventoryLayout()
  const roomy = useBreakpoint("md") && rem >= 36
  const view = (roomy && VIEWS.has(rememberedView) ? rememberedView : "list") as VolumeView
  const [creating, setCreating] = useState(false)
  const [live, setLive] = useState<Container[]>()
  // Reclaim is pointed at or focused: the rows it would take are marked.
  const [hint, setHint] = useState(false)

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

  // The containers from the socket the Containers page reads: a dot here
  // changes the moment Docker's does rather than at the next poll of the
  // list, and they say whose each volume is.
  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type === "containers") setLive(envelope.data as Container[])
  }, [])
  const ownersWait = useOwnersWait(holder, live !== undefined)
  useSocket("/docker/containers/stream", { onMessage, onClose: ownersWait.onClose })
  const containers = useMemo(() => live ?? [], [live])

  const states = useMemo(() => new Map(containers.map((c) => [c.id, c.state])), [containers])
  const productOf = useMemo(
    () => new Map(containers.map((c) => [c.id, containerProduct(c)])),
    [containers],
  )
  const volumes = useMemo(() => withLiveStates(list.data ?? [], states), [list.data, states])
  const ownerOf = useVolumeOwners(containers)
  const backups = useMemo(() => {
    const map = new Map<string, Backup>()
    for (const resource of coverage.data?.resources ?? []) {
      if (resource.kind !== "volume") continue
      const backup = backupOf(resource)
      if (backup) map.set(resource.id, backup)
    }
    return map
  }, [coverage.data])

  // A remembered "No current backup" waits for the coverage it filters by rather
  // than drawing an empty list until the Backups page answers.
  const loaded = list.data !== undefined
  const failed = !loaded && list.error !== undefined
  const valid = SHOWS.has(remembered) ? remembered : "all"
  const show: Show = valid === "unprotected" && !coverage.data ? "all" : valid
  const owners = useMemo(() => ownerShares(volumes, ownerOf), [volumes, ownerOf])
  // A holder that has gone since it was chosen is no filter. Before the
  // containers socket's first frame some owners are not known (the
  // dashboard's volumes read as a compose project of their own), so a
  // remembered holder is held, and the list waits in its ghosts
  // (`useOwnersWait`): dropped at once, the list showed every volume and
  // narrowed a moment later.
  const ownersPending = ownersWait.pending
  const holding = holderInForce(
    holder,
    owners.map((each) => each.owner.key),
    ownersPending,
  )
  // The list is read and its owners are known: what it shows is what it is.
  const ready = loaded && !ownersPending

  const matching = useMemo(
    () => visibleVolumes(volumes, { query, show, holder: holding, sort, backups, ownerOf }),
    [volumes, query, show, holding, sort, backups, ownerOf],
  )
  const inspection = useInspectionOrder(
    matching,
    (v) => v.name,
    JSON.stringify([query, show, holding, sort]),
  )
  const visible = inspection.rows
  // With one holder the toolbar offers no List / By holder, so a remembered
  // By holder would be one group round everything with no way back.
  const grouped = view === "holders" && owners.length > 1
  const groups = useMemo(
    () => (grouped ? groupByOwner(visible, owners, ownerOf) : undefined),
    [grouped, visible, owners, ownerOf],
  )
  // A filter change is a new list rather than arrivals into this one.
  const listKey = [query, show, holding, grouped].join("\u0000")

  const refreshList = list.refresh
  const refreshCoverage = coverage.refresh
  const refresh = useCallback(() => {
    refreshList()
    refreshCoverage()
  }, [refreshList, refreshCoverage])

  const { verbsFor, removing } = useVolumeVerbs({
    confirm,
    backupOf: (name) => backups.get(name),
    onRemoved: refresh,
    ownerOf,
  })
  const { reclaim, reclaiming } = useVolumeReclaim({
    confirm,
    onRead: refreshList,
    onDone: refresh,
    ownerOf,
  })
  // The marks go with the button: pressed, its dialog takes the focus and the
  // pointer, and a button the prune leaves nothing for is gone without a blur.
  const startReclaim = () => {
    setHint(false)
    void reclaim()
  }
  const choice = useVolumeChoice({
    wide,
    volumes,
    confirm,
    ownerOf,
    scope: JSON.stringify([query, show, holding]),
    onDone: refresh,
  })

  const share = pruneShare(volumes)
  const mayReclaim = can("destructive")
  // Whether the list had something to reclaim, or more than one holder, when
  // it last landed: their room on the toolbar's first line is held from the
  // first paint then, so the line does not change under the reader as the
  // list lands (as the Containers page holds its List / By project).
  const [hadReclaim, rememberReclaim] = useViewState("docker.volumes.reclaim.any", true)
  const [manyOwners, rememberManyOwners] = useViewState("docker.volumes.owners.many", true)
  useEffect(() => {
    if (!loaded) return
    if (hadReclaim !== share.volumes.length > 0) rememberReclaim(share.volumes.length > 0)
    if (manyOwners !== owners.length > 1) rememberManyOwners(owners.length > 1)
  }, [
    loaded,
    hadReclaim,
    share.volumes.length,
    rememberReclaim,
    manyOwners,
    owners.length,
    rememberManyOwners,
  ])
  const counts = useMemo(() => {
    const count = (s: Show) => volumes.filter((v) => inShow(v, s, backups.get(v.name))).length
    return {
      running: count("running"),
      stopped: count("stopped"),
      unmounted: count("unmounted"),
      prunable: count("prunable"),
      ...(coverage.data ? { unprotected: count("unprotected") } : {}),
    }
  }, [volumes, backups, coverage.data])

  const stored = storedIn(volumes)
  const mounted = volumes.filter((v) => v.usedBy.length > 0).length
  const covered = volumes.filter((v) => backups.get(v.name)?.state === "protected").length
  // Of the volumes a backup here can take: one kept on a share, in memory or
  // by another driver is not one this server is short of.
  const coverable = volumes.filter((v) => backups.get(v.name)?.state !== "elsewhere").length

  const toggleShow = (next: Show) => setShow(show === next ? "all" : next)
  const chooseHolder = (key: string) => setHolder(key)
  const toggleHolder = (key: string) => setHolder(holding === key ? "" : key)
  const onSort = (key: SortKey) =>
    setSort((current) =>
      current.key === key ? { key, desc: !current.desc } : { key, desc: FIRST_DIRECTION[key] },
    )
  const clearFilters = () => {
    setQuery("")
    setShow("all")
    setHolder("")
  }
  const reclaimWords =
    share.size > 0
      ? `Reclaim ${bytes(share.size)}`
      : `Reclaim ${plural(share.volumes.length, "volume")}`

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
        // A run under way holds what it was started on.
        if (choice.busy) return true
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
        // The holder narrows within a chip, so it lets go first.
        if (holding) {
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
        ...(share.volumes.length > 0 || show === "prunable"
          ? [
              {
                id: "reclaimable",
                label:
                  show === "prunable"
                    ? "Show every volume"
                    : "Show the volumes a prune would delete",
                run: () => toggleShow("prunable"),
              },
            ]
          : []),
        ...(mayReclaim && share.volumes.length > 0 && !reclaiming
          ? [{ id: "reclaim", label: reclaimWords, run: startReclaim }]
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
              <VerdictButton pressed={show === "prunable"} onPress={() => toggleShow("prunable")}>
                <Status
                  verdict="warning"
                  label={
                    <>
                      <span className="@max-3xs/identity:hidden">
                        {plural(share.volumes.length, "volume")} a prune would delete
                      </span>
                      <span className="hidden @max-3xs/identity:inline">
                        {plural(share.volumes.length, "prunable volume")}
                      </span>
                    </>
                  }
                />
                <span className="sr-only">, only those volumes</span>
              </VerdictButton>
            ) : loaded && volumes.length > 0 ? (
              <Status verdict="ok" label="A prune would delete nothing" />
            ) : undefined
          }
          // On a server with none, the empty state offers it.
          command={loaded && volumes.length === 0 ? undefined : createButton}
          // One line, left off from the end where it has no room
          // (`DockerIdentity`): how many first, the backups last.
          // None on a server with no volumes: the empty state under it says so.
          facts={
            failed || (loaded && volumes.length === 0) ? undefined : !loaded ? (
              <TextShimmer>Reading the volumes…</TextShimmer>
            ) : (
              <>
                <Fact className="numeric">{plural(volumes.length, "volume")}</Fact>
                <Fact className="numeric">{bytes(stored)} stored</Fact>
                <Fact className="numeric max-sm:hidden">{mounted} mounted</Fact>
                {coverage.data && (
                  <Fact className="numeric max-sm:hidden">
                    {covered} of {coverable} backups current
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
          // above names it. The toolbar and the rows are one block.
          <section ref={inventoryRef} aria-label="Every volume" className="min-w-0 space-y-4">
            <VolumeToolbar
              sort={
                !wide && (
                  <InventorySort
                    order={sort}
                    labels={{
                      name: "Volume",
                      mounted: "Mounted by",
                      standing: "State",
                      created: "Created",
                      size: "Size",
                    }}
                    onSort={onSort}
                  />
                )
              }
              query={query}
              onQuery={setQuery}
              counts={counts}
              show={show}
              onShow={setShow}
              owners={owners}
              holder={holding}
              onHolder={chooseHolder}
              view={roomy ? view : undefined}
              onView={setView}
              shown={visible.length}
              total={volumes.length}
              loaded={ready}
              failed={failed}
              manyOwners={manyOwners}
              reclaim={
                mayReclaim
                  ? {
                      share: loaded ? { count: share.volumes.length, size: share.size } : undefined,
                      remembered: hadReclaim,
                      running: reclaiming,
                      onReclaim: startReclaim,
                      onHint: setHint,
                    }
                  : undefined
              }
              onClear={clearFilters}
            />
            {failed && list.error ? (
              <ErrorState error={list.error} what="the volumes" onRetry={list.refresh} />
            ) : ready && visible.length === 0 ? (
              <EmptyState
                icon={Warning}
                title="Nothing matches those filters"
                description="Clear the search, or look under a different chip."
                className="my-4"
                action={
                  <Button size="sm" variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <VolumeList
                wide={wide}
                key={listKey}
                rows={visible}
                groups={groups}
                loading={!ready}
                sort={sort}
                onSort={onSort}
                productOf={productOf}
                backups={backups}
                ownerOf={ownerOf}
                onHolder={toggleHolder}
                verbs={verbsFor}
                removing={removing}
                onOpen={(name) => router.push(volumeHref(name))}
                hint={hint && !reclaiming && share.volumes.length > 0}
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
