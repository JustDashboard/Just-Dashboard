"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { Database } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import type {
  BackupJob,
  BackupResourceReport,
  ComposeStack,
  Container,
  VolumeDetail,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { usePoll } from "@/hooks/use-poll"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { useConfirm } from "@/components/confirm-dialog"
import { useDetailTab } from "@/components/detail-page"
import { useVolumeVerbs } from "@/components/docker/volume-actions"
import { VolumeIdentity, VolumeIdentityWaiting } from "@/components/docker/volume-identity"
import { VolumeOverview } from "@/components/docker/volume-overview"
import { VolumeConfiguration } from "@/components/docker/volume-configuration"
import { VolumeFilesTab } from "@/components/docker/volume-files-tab"
import {
  backupOf,
  volumeFilesRoot,
  volumeKeptElsewhere,
  withLiveStates,
  type Backup,
} from "@/components/docker/volumes"
import { IdentityVerbs } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { containerProduct } from "@/components/product-logo"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ViewTabList } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { decodeSegment } from "@/lib/route-params"

/**
 * Every view a volume's page has, in the strip's order. `mounts` and
 * `backups` are not drawn: they were views of their own until 0.9.3 and are
 * now sections of the Overview, so an old link to either lands there.
 */
const VIEWS = ["overview", "files", "configuration", "mounts", "backups"] as const
type View = (typeof VIEWS)[number]

/** The page's gutter, said once for the head, the strip and the Overview. */
const GUTTER = "px-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]"

/**
 * A workbench view's box (Files, Configuration): a surface to work in rather
 * than a page to read, so it runs to the sheet's edges with the window's
 * height under the strip's hairline, draws no frame of its own and owns its
 * scrolling (`recipes/workbench.md`).
 */
const WORKBENCH_PANE = "flex min-h-0 flex-1 flex-col bg-card"

/**
 * One volume, as a place of its own.
 *
 * It was a `SidePanel` over the Volumes table until 0.8.7, then a page with
 * the table beside it from `xl` as a rail, an Alt+↑/↓ walk, and a wiring
 * picture of who mounts it and where it is backed up over a small file
 * browser. On 10 Dec 2026 it was given the container page's shape (PR #696):
 * no rail and no walk, no picture, the volume and its views the whole width
 * of the sheet. The list is one press back.
 *
 * The head is the way back, then the volume's line: the product whose data it
 * holds, its name and standing, the facts that are not the expected answer,
 * Back up when nothing covers it and `⋯`. Under it the views, in the address
 * as `?tab=`: the Overview is read in the page's gutter (who mounts it, what
 * fills it, what backs it up); Files and Configuration are workbenches that
 * run to the sheet's edges, as the container's Storage and Configuration do.
 */
export function VolumePage() {
  const params = useParams<{ name: string }>()
  const name = decodeSegment(params.name)
  const refresh = useRef<() => void>(() => {})
  const onRefresh = useCallback((run: () => void) => {
    refresh.current = run
  }, [])
  return (
    <Workspace
      name="Volume"
      stateKey={`volume.${name}`}
      refresh={() => refresh.current()}
      search={false}
      rows={false}
    >
      <Page fill="workspace">
        <VolumeBody key={name} name={name} onRefresh={onRefresh} />
      </Page>
    </Workspace>
  )
}

function VolumeBody({
  name,
  onRefresh,
}: {
  name: string
  /** Hands the page what its refresh key reads again. */
  onRefresh: (run: () => void) => void
}) {
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const [asked, setTab] = useDetailTab(VIEWS, { remember: "docker.volume.tab" })

  const detail = usePoll(
    (signal) => get<VolumeDetail>(`/docker/volumes/${encodeURIComponent(name)}`, undefined, signal),
    30_000,
    [name],
    { enabled: name !== "" },
  )
  const live = useLiveContainers()
  // As the table asks it: rarely, because discovery walks every module.
  const report = usePoll(
    (signal) => get<BackupResourceReport>("/backups/resources", undefined, signal),
    5 * 60_000,
  )
  // A volume whose files no folder here holds says so from its own read,
  // whether or not the coverage has answered (or may be read at all).
  const kept = detail.data ? volumeKeptElsewhere(detail.data) : undefined
  const backup = useMemo<Backup | undefined>(
    () =>
      kept
        ? { state: "elsewhere", jobs: [], kept }
        : backupOf(
            report.data?.resources.find(
              (resource) => resource.kind === "volume" && resource.id === name,
            ),
          ),
    [report.data, name, kept],
  )
  const coverage: "reading" | "unreadable" | "read" = report.data
    ? "read"
    : report.error
      ? "unreadable"
      : "reading"
  // Where each covering job writes and when it last finished. The coverage
  // names the jobs; without this read they are drawn by name alone.
  const jobs = usePoll((signal) => get<BackupJob[]>("/backups/", undefined, signal), 60_000, [], {
    enabled: (backup?.jobs.length ?? 0) > 0,
  })
  const stackList = usePoll(
    (signal) => get<ComposeStack[]>("/docker/stacks/", undefined, signal),
    60_000,
  )
  const stacks = useMemo(
    () => new Set((stackList.data ?? []).map((stack) => stack.name)),
    [stackList.data],
  )

  const volume = useMemo(
    () => (detail.data ? withLiveStates([detail.data], live.states)[0] : undefined),
    [detail.data, live.states],
  )
  const { verbsFor } = useVolumeVerbs({
    confirm,
    backupOf: () => backup,
    // The page is about a volume that is gone: back to the ones that are not.
    onRemoved: () => router.replace("/docker/volumes"),
  })

  // Whether this page has ever had its volume, so one removed from under it
  // is told apart from an address that never named one. A failed read keeps
  // the last answer (`usePoll`), so the 404 alone says it went.
  const loaded = useRef(false)
  const gone = detail.error instanceof ApiError && detail.error.status === 404
  useEffect(() => {
    if (volume) loaded.current = true
    if (gone && loaded.current) router.replace("/docker/volumes")
  }, [volume, gone, router])

  const refreshDetail = detail.refresh
  const refreshReport = report.refresh
  const changed = useCallback(() => {
    refreshDetail()
    refreshReport()
  }, [refreshDetail, refreshReport])
  useEffect(() => onRefresh(changed), [onRefresh, changed])

  // A volume whose files are never on this server (another driver's, with no
  // mountpoint) has no Files view, and an address that asks for one opens
  // the Overview. Until it is read the view is offered: every local volume
  // has one, and the strip should not change when the read lands.
  const hasFiles = !volume || volumeFilesRoot(volume) !== undefined
  const tab: View =
    asked === "mounts" || asked === "backups" || (asked === "files" && !hasFiles)
      ? "overview"
      : asked
  const views = volume
    ? [
        { key: "overview", label: "Overview" },
        ...(hasFiles ? [{ key: "files", label: "Files" }] : []),
        { key: "configuration", label: "Configuration" },
      ]
    : []
  const verbs = volume
    ? verbsFor(volume).map((verb) => ({
        ...verb,
        // The one command is the step the volume is short of: a backup.
        // Everything else, Remove first among them, is behind ⋯.
        inline: verb.key === "backup",
      }))
    : []

  return (
    <>
      <div className={cn("flex min-w-0 shrink-0 flex-col gap-4 pt-5 md:pt-6", GUTTER)}>
        <PageContext
          back={{ href: "/docker/volumes", label: "Volumes" }}
          title={volume?.name ?? name}
          actions={
            <span className="flex items-center max-sm:hidden">
              <WorkspaceHelp />
            </span>
          }
        />
        {volume ? (
          <VolumeIdentity
            volume={volume}
            productOf={live.productOf}
            backup={backup}
            stacks={stacks}
            {...IdentityVerbs({ verbs, name: volume.name })}
          />
        ) : detail.error ? null : (
          <VolumeIdentityWaiting />
        )}
      </div>

      {detail.error && !volume && (
        <div className={cn("py-6", GUTTER)}>
          {gone ? (
            <EmptyState
              icon={Database}
              title={`No volume named ${name || "that"} on this server`}
              description="It may have been removed or pruned, or the name in the link is misspelt."
              action={
                <Button size="sm" variant="outline" asChild>
                  <Link href="/docker/volumes">Back to the volumes</Link>
                </Button>
              }
            />
          ) : (
            <ErrorState error={detail.error} />
          )}
        </div>
      )}
      {!volume && !detail.error && (
        // The strip's own box (its margin, its 40px and its hairline across
        // the sheet) and the Overview's padding, so neither moves when the
        // volume lands.
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-slot="volume-waiting">
          <div
            aria-hidden
            className={cn("mt-3 box-content h-10 shrink-0 border-b border-hairline", GUTTER)}
          />
          {tab === "files" ? (
            // Files holds its own shape before the volume is read: the side
            // column and the manager, nothing open.
            <div className={WORKBENCH_PANE}>
              <VolumeFilesTab volume={undefined} productOf={live.productOf} />
            </div>
          ) : (
            <div className={cn("flex flex-col gap-3 py-6 md:py-8", GUTTER)}>
              <LoadingRows rows={6} />
            </div>
          )}
        </div>
      )}

      {volume && (
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <ViewTabList
            label={`Views of ${volume.name}`}
            views={views}
            value={tab}
            className={cn("mt-3", GUTTER)}
          />

          <TabsContent
            value="overview"
            className={cn("min-h-0 flex-1 overflow-y-auto", tab === "overview" && "animate-rise")}
          >
            <div className={cn("mx-auto w-full max-w-[1440px] py-6 md:py-8", GUTTER)}>
              <VolumeOverview
                volume={volume}
                productOf={live.productOf}
                stacks={stacks}
                coverage={coverage}
                backup={backup}
                jobs={jobs.data}
                onFiles={() => setTab("files")}
              />
            </div>
          </TabsContent>

          {/* The workbenches: the window's height, the sheet's edges. */}
          <TabsContent value="files" className={WORKBENCH_PANE}>
            {tab === "files" && <VolumeFilesTab volume={volume} productOf={live.productOf} />}
          </TabsContent>

          <TabsContent value="configuration" className={WORKBENCH_PANE}>
            {tab === "configuration" && (
              <VolumeConfiguration
                volume={volume}
                stacks={stacks}
                stacksRead={stackList.data !== undefined || stackList.error !== undefined}
              />
            )}
          </TabsContent>
        </Tabs>
      )}
      {dialog}
    </>
  )
}

/**
 * The containers as the socket says they are now: a volume read every half
 * minute says a container is running long after it stopped, and the state
 * and the products its users run come from here.
 */
function useLiveContainers() {
  const [live, setLive] = useState<Container[]>()
  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type === "containers") setLive(envelope.data as Container[])
  }, [])
  useSocket("/docker/containers/stream", { onMessage })
  const states = useMemo(() => new Map((live ?? []).map((c) => [c.id, c.state])), [live])
  const productOf = useMemo(
    () => new Map((live ?? []).map((c) => [c.id, containerProduct(c)])),
    [live],
  )
  return { states, productOf }
}
