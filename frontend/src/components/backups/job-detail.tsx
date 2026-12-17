"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { useSessionState } from "@/lib/view-state"
import {
  Archive,
  CloudDownload,
  Database,
  Download,
  FolderOpen,
  LockClosed,
  ShieldCheck,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { downloadUrl, get, post } from "@/lib/api"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import type {
  BackupArchiveEntry,
  BackupJob,
  BackupResourceReport,
  BackupRestoreResult,
  BackupRestoreVerification,
  BackupRestoreTarget,
  BackupRun,
  Container,
  DbConnection,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { restoreCheckStatus } from "@/lib/restore-check"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { DetailPage } from "@/components/detail-page"
import { Fact, FactLine } from "@/components/fact-line"
import { Detail, DetailList } from "@/components/detail-list"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { TileTrend } from "@/components/sparkline"
import { HUE } from "@/components/live-figure"
import { ReadingLine } from "@/components/reading-line"
import { WireMark } from "@/components/wire/wire"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Status } from "@/components/status-dot"
import { Modal } from "@/components/modal"
import { Field, FormNote } from "@/components/form"
import { VerbActions, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { contentsLabel, scheduleLabel, targetLabel } from "@/components/backups/shared"
import { holdingReading } from "@/components/backups/readings"
import { LastRun, importedFrom } from "@/components/backups/job-card"
import { RunContents, RunEncryption, RunLog, RunRail } from "@/components/backups/job-runs"
import { JobMark, destinationProduct, jobProducts, jobProject } from "@/components/backups/marks"
import { ProductLogo } from "@/components/product-logo"
import { JobTakes } from "@/components/backups/job-takes"
import { FileIcon } from "@/components/file-icon"
import { useJobVerbs } from "@/components/backups/job-verbs"
import { useQuerySelection } from "@/hooks/use-query-selection"
import { PaneBack, paneShown } from "@/components/phone-panes"
import { useBelow } from "@/lib/breakpoints"
import { rangeSelection } from "@/components/workspace/selection"

type Confirm = ReturnType<typeof useConfirm>["confirm"]

function singleId(values: string[]) {
  const id = Number(values[0])
  return values.length === 1 && Number.isSafeInteger(id) && id > 0 && String(id) === values[0]
    ? id
    : null
}

function clearRestoreRequest() {
  const url = new URL(window.location.href)
  url.searchParams.delete("restore")
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
}

/**
 * One job: what it is, its runs, and what can be done with a run — read its
 * log, look inside it, put files back, put a database back, prove it restores,
 * take it off the server.
 *
 * This was a sheet over the job table until 2026-09-21. A run carries a log,
 * an archive you browse, and two restores that each opened a dialog *on top
 * of* the sheet — three surfaces deep for a thing you are reading carefully,
 * because restoring from the wrong run is not recoverable. So a job is its own
 * destination, the dialogs are dialogs over a page, and `/deploy/[id]/runs`
 * already had the shape.
 *
 * It opens the way the dashboard's other things open: an identity line — the
 * products it covers as its mark, its name, what it takes and where it writes
 * and when it runs as facts, its last outcome at the far end — then what it
 * takes, one line each (`JobTakes`), then one reading as a sentence: what it
 * holds and how much of it is kept, with the archive's size over the runs as
 * its trend. A picture wired what it takes through this server to where it
 * writes until 13 Dec 2026, when every such diagram went. Four tiles stood
 * there until 0.8.7, and three of them were a bare figure said elsewhere on
 * the page: how the last run went is the identity line's end and the rail's
 * first row, and when it runs next is the identity line's.
 *
 * Its runs are a rail beside the run they show, the deployment run page's
 * Details shape: each run its outcome, what started it, how long it took and
 * its archive's size as a figure, and the inspector of the picked one — its log with the failing line washed, what
 * the archive holds by its manifest, its recovery check and its files. With
 * none picked it shows the newest, because a page about a job is opened to
 * see how last night went. A table of runs with the chosen one's log in a
 * panel two screens below it was the shape before, and a reader comparing
 * three runs scrolled between them.
 */
export function JobPage() {
  const { job: jobId } = useParams<{ job: string }>()
  const router = useRouter()
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const search = useSearchParams()
  const selectedId = singleId(search.getAll("run"))
  const restoreAsked = selectedId && singleId(search.getAll("restore"))
  // Remove an incomplete handoff before useQuerySelection's effect can fill in
  // a remembered run. Even a reload must never see that as a restore link.
  useLayoutEffect(() => {
    if (search.has("restore") && !restoreAsked) clearRestoreRequest()
  }, [search, restoreAsked])
  const [, selectRun] = useQuerySelection("run")
  const setSelectedId = (id: number | null) => {
    selectRun(id === null ? null : String(id))
    // A deployment's restore request belongs only to the run in its link.
    if (search.has("restore")) clearRestoreRequest()
  }
  const [restore, setRestore] = useState<{ run: BackupRun; paths: string[] } | null>(null)
  const [restoreDatabase, setRestoreDatabase] = useState<{
    run: BackupRun
    connectionId?: number
  } | null>(null)
  const [browsing, setBrowsing] = useState<BackupRun | null>(null)
  const [verifying, setVerifying] = useState<number | null>(null)
  const jobPoll = usePoll(
    (signal) => get<BackupJob>(`/backups/${jobId}`, undefined, signal),
    15000,
    [jobId],
  )
  const job = jobPoll.data ?? null
  const runs = usePoll(
    (signal) =>
      get<{ runs: BackupRun[]; running: boolean }>(`/backups/${jobId}/runs`, undefined, signal),
    5000,
    [jobId],
  )
  // What the job takes is named from the report the list page reads.
  const resources = usePoll(
    (signal) => get<BackupResourceReport>("/backups/resources", undefined, signal),
    60000,
  )
  // Only for the marks: a volume is drawn as the image of what mounts it.
  const docker = usePoll(
    (signal) => get<Container[]>("/docker/containers/", undefined, signal),
    60000,
  )
  const containers = useMemo(() => docker.data ?? [], [docker.data])
  const resourceList = useMemo(() => resources.data?.resources ?? [], [resources.data])
  const verbsFor = useJobVerbs({
    confirm,
    refresh: () => {
      jobPoll.refresh()
      runs.refresh()
    },
    // Editing is a page of its own: the job's settings, one section each.
    onEdit: (one) => router.push(`/backups/${one.id}/edit`),
    // Deleting a job from its own page has to leave it: what the page is about
    // is gone, and the list is where the reader was.
    onDeleted: () => router.replace("/backups"),
  })
  const verbs = job ? verbsFor(job) : []
  const runList = runs.data?.runs ?? []
  const askedRun = runList.find((run) => run.id === selectedId)
  // An older run can fall outside the recent history. Never offer another run's restores for it.
  const shown = search.has("run") ? askedRun : runList[0]
  // On a phone a run is a page of its own: the runs are plain rows in the
  // page's scroll, and picking one shows it in their place with a way back,
  // where the rail was a box cut off at 320px over the run it showed.
  const phone = useBelow("lg")
  const opened = Boolean(askedRun)
  // The switch hides the pane that has the keyboard, the rail's button going
  // in and Back coming out, so the keyboard is moved with it: to the run's
  // heading once it is shown, and back to the run it came from once the rail
  // is. The selection lands through the address, so this waits for that.
  const arrival = useRef<{ to: "run" } | { to: "rail"; id: number } | null>(null)
  const openRun = (id: number | null) => {
    if (phone) {
      arrival.current =
        id !== null ? { to: "run" } : selectedId !== null ? { to: "rail", id: selectedId } : null
    }
    setSelectedId(id)
    if (phone) document.querySelector("[data-workspace-shell-scroll]")?.scrollTo({ top: 0 })
  }
  useEffect(() => {
    const next = arrival.current
    if (!next || (next.to === "run") !== opened) return
    arrival.current = null
    if (next.to === "run") {
      document.querySelector<HTMLElement>("[data-run-heading]")?.focus({ preventScroll: true })
    } else {
      // Scrolled to if it has to be: the run opened may have been far down the list.
      document.querySelector<HTMLElement>(`[data-workspace-item="run:${next.id}"]`)?.focus()
    }
  }, [opened])

  // ?run=<id>&restore=<connection> is how a deployment's data-aware rollback
  // hands the reader here ("Restore in place to this point"): that run's
  // database restore opens once with the release's dump chosen, behind the
  // same destructive confirmation as ever. Who may not restore is not asked.
  const [handedOver, setHandedOver] = useState(false)
  if (
    !handedOver &&
    restoreAsked !== null &&
    askedRun?.status === "success" &&
    can("destructive") &&
    askedRun.manifest?.databaseDumps?.some((dump) => dump.connectionId === restoreAsked)
  ) {
    setHandedOver(true)
    setRestoreDatabase({ run: askedRun, connectionId: restoreAsked })
  }

  const verify = async (run: BackupRun) => {
    setVerifying(run.id)
    try {
      await post(`/backups/runs/${run.id}/verify-restore`)
      notify.success("Application recovery verified", {
        description: "The restored canary passed and temporary resources were removed.",
      })
    } catch (err) {
      notify.error("Recovery check did not pass", err)
    } finally {
      setVerifying(null)
      runs.refresh()
    }
  }

  const browse = (run: BackupRun) => {
    setSelectedId(run.id)
    setBrowsing({ ...run })
  }

  const runVerbs = (run: BackupRun): Verb[] => {
    if (run.status !== "success") return []
    const out: Verb[] = []
    if (can("destructive")) {
      out.push({
        key: "restore",
        label: "Restore files…",
        icon: CloudDownload,
        run: () => setRestore({ run, paths: [] }),
      })
      if ((run.manifest?.databaseDumps?.length ?? 0) > 0) {
        out.push({
          key: "restore-db",
          label: "Restore database…",
          icon: Database,
          run: () => setRestoreDatabase({ run }),
        })
      }
    }
    if (job?.recovery && can("system.admin")) {
      out.push({
        key: "verify",
        label: "Verify restore",
        icon: ShieldCheck,
        disabled: verifying === run.id,
        run: () => void verify(run),
      })
    }
    if (can("system.admin")) {
      out.push({
        key: "download",
        // The download is the archive inside, so it opens without the key.
        label: run.manifest?.encryption ? "Download decrypted archive" : "Download archive",
        icon: Download,
        run: () => window.open(downloadUrl(`/backups/runs/${run.id}/download`), "_blank"),
      })
    }
    return out
  }

  // Oldest first, as a trend reads into the present; failed runs took no archive.
  const sizes = [...runList]
    .reverse()
    .filter((run) => run.status === "success")
    .map((run) => run.sizeBytes)
  const failed = runList.filter((run) => run.status === "failed").length
  const products = job ? jobProducts(job, resourceList, containers) : []
  const holding = job && holdingReading(job, sizes.at(-1))
  const pauses = job?.pauseContainers ?? []
  const rail = (
    <RunRail
      runs={runList}
      selectedId={phone ? undefined : shown?.id}
      onSelect={(run) => openRun(run.id)}
    />
  )

  // Escape lets go of the run picked, back to the newest, as it did when the
  // page held its own workspace; a press another control took is left alone.
  useEffect(() => {
    if (!search.has("run")) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (document.querySelector("[role=dialog], [role=menu]")) return
      const target = event.target as HTMLElement | null
      const typing =
        target?.closest("textarea, select, [contenteditable='true']") ||
        (target instanceof HTMLInputElement && target.type !== "checkbox")
      if (typing) return
      setSelectedId(null)
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })

  return (
    <DetailPage
      name="Backups"
      stateKey={`backups.${jobId}`}
      refresh={() => {
        jobPoll.refresh()
        runs.refresh()
      }}
      back={{ href: "/backups", label: "Backups" }}
      title={job?.name ?? "Backup"}
      identity={
        job && holding ? (
          <JobIdentity
            job={job}
            products={products}
            project={jobProject(job, resourceList)}
            pauses={pauses}
            verbs={verbs}
          />
        ) : jobPoll.loading && !job ? (
          <IdentityHeader loading state command menu={false} />
        ) : undefined
      }
    >
      {jobPoll.error && !job && <ErrorState error={jobPoll.error} />}
      {jobPoll.loading && !job && <LoadingRows />}

      {job && holding && (
        <>
          {/* What it takes, and what it leaves out, under the identity
                line that says where it writes and when it runs. */}
          <DetailList
            labelWidth="fixed"
            className={cn("animate-rise text-body", paneShown(!opened))}
          >
            <Detail label="Takes">
              <JobTakes job={job} resources={resourceList} containers={containers} />
            </Detail>
            {job.excludes.length > 0 && (
              <Detail label="Excludes">
                <ul className="min-w-0 space-y-0.5 font-mono text-xs">
                  {job.excludes.map((path) => (
                    <li key={path} className="truncate">
                      {path}
                    </li>
                  ))}
                </ul>
              </Detail>
            )}
          </DetailList>

          {/* Out by the line's own inset, as a run of them stands, so its
                mark is on the page's edge. */}
          <div className={cn("-mx-2 animate-rise", paneShown(!opened))}>
            <ReadingLine
              mark={
                <WireMark size="md" hue={HUE.disk}>
                  <Archive aria-hidden />
                </WireMark>
              }
              name="Holding"
              hint={holding.hint}
              trend={
                <TileTrend
                  values={sizes}
                  label="Archive size, oldest run to newest"
                  color={HUE.disk}
                />
              }
            >
              {holding.words}
            </ReadingLine>
          </div>

          <Panel plain>
            <PanelHeader
              className={paneShown(!opened)}
              title="Runs"
              actions={
                runs.data?.running ? (
                  <Status state="running" label={<TextShimmer>running now</TextShimmer>} />
                ) : (
                  runList.length > 0 && (
                    <span className="numeric text-hint text-muted-foreground">
                      {plural(runList.length, "run")}
                      {failed > 0 && (
                        <>
                          {" · "}
                          <span className="text-destructive">{failed} failed</span>
                        </>
                      )}
                    </span>
                  )
                )
              }
            />
            <PanelBody flush className="pt-3">
              {runs.error && runs.data && (
                <Notice title="Run history could not refresh" tone="warning" className="mb-3">
                  <p>Showing the last successful reading. {runs.error.message}</p>
                  <Button size="xs" variant="outline" onClick={runs.refresh} className="mt-2">
                    Retry run history
                  </Button>
                </Notice>
              )}
              {runs.error && !runs.data ? (
                <div className="space-y-2">
                  <ErrorState error={runs.error} />
                  <Button size="xs" variant="outline" onClick={runs.refresh}>
                    Retry run history
                  </Button>
                </div>
              ) : runs.loading && !runs.data ? (
                <LoadingRows rows={3} />
              ) : !shown && search.has("run") ? (
                <>
                  <Notice tone="warning" title="Run unavailable" className="mb-3">
                    {selectedId ? `Run ${selectedId}` : "The requested run"} is missing from this
                    job’s recent history. {runList.length > 0 && "Choose a run below."}
                  </Notice>
                  {runList.length > 0 && rail}
                </>
              ) : runList.length === 0 ? (
                <EmptyNote>No runs yet. Run now takes the first one.</EmptyNote>
              ) : (
                // One frame round the rail and the run it shows, the run
                // page's Details: the rail decides what the inspector holds.
                // Below `lg` there is no frame: one of the two, in the page.
                <div className="grid min-w-0 lg:h-[min(80svh,48rem)] lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:overflow-hidden lg:rounded-xl lg:border lg:bg-card">
                  <div
                    className={cn(
                      "min-h-0 lg:overflow-y-auto lg:border-r lg:p-2",
                      paneShown(!opened),
                    )}
                  >
                    {rail}
                  </div>
                  <div className={cn("min-h-0 min-w-0 lg:overflow-y-auto", paneShown(opened))}>
                    {shown && (
                      <RunInspector
                        key={shown.id}
                        onBack={() => openRun(null)}
                        run={shown}
                        verbs={runVerbs(shown)}
                        browsing={browsing}
                        onBrowse={() => browse(shown)}
                        onRestorePaths={(paths) => setRestore({ run: shown, paths })}
                        canRestore={can("destructive") && shown.status === "success"}
                      />
                    )}
                  </div>
                </div>
              )}
            </PanelBody>
          </Panel>
        </>
      )}
      {dialog}

      {restore && (
        <RestoreFilesDialog
          run={restore.run}
          paths={restore.paths}
          confirm={confirm}
          onOpenChange={(open) => !open && setRestore(null)}
          onDone={runs.refresh}
        />
      )}
      {restoreDatabase && (
        <RestoreDatabaseDialog
          run={restoreDatabase.run}
          connectionId={restoreDatabase.connectionId}
          confirm={confirm}
          onOpenChange={(open) => !open && setRestoreDatabase(null)}
          onDone={runs.refresh}
        />
      )}
    </DetailPage>
  )
}

/**
 * The job's mark on its identity line, at the line's own 40px tile. A job that
 * writes one product's data (or none it can name) is that logo on the tile;
 * one led by a project or holding several is the `JobMark` stack. `JobMark`'s
 * own `lg` tile is 48px, which on a phone stood the line's one row 6px taller
 * than the loading line's, so the page moved when the job landed.
 */
function JobTile({ products, project }: { products: string[]; project?: number }) {
  if (project === undefined && products.length <= 1)
    return <ProductLogo id={products[0]} fallback={Archive} />
  return <JobMark products={products} project={project} size="lg" />
}

/**
 * The line a job's page opens on: what it takes as the things themselves,
 * its name, how its last run went as its state, and the facts it is opened
 * to check — what it takes, where it writes, what it pauses, whether it is
 * encrypted, and its recovery check. Its verbs are the line's own: Run now
 * as the command and the rest behind `⋯`.
 */
function JobIdentity({
  job,
  products,
  project,
  pauses,
  verbs,
}: {
  job: BackupJob
  products: string[]
  project?: number
  pauses: string[]
  verbs: Verb[]
}) {
  return (
    <IdentityHeader
      className="animate-rise"
      logo={<JobTile products={products} project={project} />}
      title={job.name}
      state={<LastRun job={job} />}
      facts={
        <>
          {/* What it takes, without the count of containers it pauses:
              they are named after where it writes. */}
          <Fact>{contentsLabel({ ...job, pauseContainers: undefined })}</Fact>
          <Fact product={destinationProduct(job)} mono={job.targetKind === "local"}>
            {targetLabel(job)}
          </Fact>
          {/* When it runs, and when next, whatever it pauses: a job that
              pauses containers once had nowhere on its page saying when it
              runs again. */}
          {!job.imported && (
            <Fact>
              {job.schedule ? (
                <>
                  {scheduleLabel(job.schedule)}
                  {" · "}
                  <span>
                    {!job.enabled
                      ? "schedule paused"
                      : job.nextRun
                        ? `next ${relativeTime(job.nextRun)}`
                        : "not scheduled"}
                  </span>
                </>
              ) : (
                "runs by hand"
              )}
            </Fact>
          )}
          {pauses.length > 0 && (
            <Fact>
              pauses <span className="mx-0.5 font-mono">{pauses.join(", ")}</span> while it archives
            </Fact>
          )}
          {job.encrypt && <Fact>encrypted with this server&apos;s backup key</Fact>}
          {job.imported && <Fact>{importedFrom(job)}</Fact>}
          {job.recovery && (
            <Fact>
              recovery check {job.recovery.automatic ? "after every run" : "on request"} · schema{" "}
              {job.recovery.schemaVersion}
            </Fact>
          )}
        </>
      }
      {...IdentityVerbs({ verbs, name: job.name })}
    />
  )
}

/**
 * The run the rail has picked: what it was, its recovery check, its log, what
 * the archive holds, where the archive is, and — on request — its files.
 */
function RunInspector({
  run,
  verbs,
  browsing,
  canRestore,
  onBrowse,
  onRestorePaths,
  onBack,
}: {
  /** On a phone, back to the runs it was opened from. */
  onBack: () => void
  run: BackupRun
  verbs: Verb[]
  browsing: BackupRun | null
  canRestore: boolean
  onBrowse: () => void
  onRestorePaths: (paths: string[]) => void
}) {
  const [showFiles, setShowFiles] = useSessionState(`backups.run.${run.id}.files.open`, false)
  useEffect(() => {
    if (browsing?.id === run.id) setShowFiles(true)
  }, [browsing, run.id, setShowFiles])
  const verification = run.restoreVerification
  return (
    <section
      aria-label={`Run ${run.id}`}
      className="min-w-0 animate-rise space-y-5 max-lg:space-y-4 lg:p-5"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3">
        {/* On the title's line, not the block's: pulled up by half of what
            the arrow's box is taller than that line, under a mouse and under
            a finger, or it hung between the title and the date. */}
        <PaneBack
          label="Back to runs"
          onClick={onBack}
          className="-mt-1.25 -mr-2 self-start pointer-coarse:-mt-2.25"
        />
        <div className="min-w-0 flex-1 space-y-1">
          {/* Where the keyboard lands when a phone opens the run, so it is
              read first; Back is one Shift+Tab away. Reached only from
              script, so it draws no ring and is no stop of its own. */}
          <h3
            data-run-heading
            tabIndex={-1}
            className="flex min-w-0 items-center gap-3 text-title font-semibold tracking-tight outline-none"
          >
            Run {run.id}
            <Status state={run.status} tone={run.status === "failed" ? "danger" : undefined} />
          </h3>
          <FactLine className="text-xs text-muted-foreground">
            <Fact className="numeric">{timestamp(run.startedAt)}</Fact>
            <Fact>{run.trigger.replaceAll("_", " ")}</Fact>
            {!run.imported && (
              <Fact>
                took <span className="numeric text-foreground">{run.duration ?? "—"}</span>
              </Fact>
            )}
            {run.sizeBytes > 0 && (
              <Fact className="numeric text-foreground">{bytes(run.sizeBytes)}</Fact>
            )}
            {run.manifest?.encryption && (
              <Fact>
                <span className="inline-flex items-center gap-1">
                  <LockClosed aria-hidden className="size-3" />
                  encrypted
                </span>
              </Fact>
            )}
          </FactLine>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {run.status === "success" && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (showFiles) setShowFiles(false)
                else onBrowse()
              }}
            >
              <FolderOpen />
              {showFiles ? "Hide files" : "Browse files"}
            </Button>
          )}
          <VerbActions verbs={verbs} menuLabel={`More actions for run ${run.id}`} />
        </div>
      </header>

      {verification && (
        <div className="space-y-2 text-body">
          <Status {...restoreCheckStatus(verification)} />
          {verification.detail && <p>{verification.detail}</p>}
          <DetailList>
            {verification.trigger && (
              <Detail label="Started by">{restoreStarter[verification.trigger]}</Detail>
            )}
            <Detail label="Recovery check">#{verification.id}</Detail>
            <Detail label="Schema">{verification.schemaVersion}</Detail>
            <Detail label="Temporary resources">
              {verification.cleanupComplete ? "Removed" : "Cleanup pending"}
            </Detail>
          </DetailList>
          {verification.applicationImage && (
            <p className="font-mono text-hint break-all text-muted-foreground">
              {verification.applicationImage}
            </p>
          )}
        </div>
      )}

      <RunLog log={run.log} />
      {run.manifest && <RunContents manifest={run.manifest} />}
      {run.manifest?.encryption && <RunEncryption encryption={run.manifest.encryption} />}
      {run.imported && <RunOrigin run={run} />}
      {run.artifact && (
        <p className="font-mono text-hint break-all text-muted-foreground">{run.artifact}</p>
      )}
      {showFiles && (
        <ArchiveBrowser run={run} canRestore={canRestore} onRestorePaths={onRestorePaths} />
      )}
    </section>
  )
}

/** Who started a restore check, as the run's own trigger is said. */
const restoreStarter: Record<NonNullable<BackupRestoreVerification["trigger"]>, string> = {
  manual: "a person",
  automatic: "the backup, after it ran",
  deployment: "a deployment",
  hub_link: "Just Hub",
}

/**
 * Where an imported run came from: the server, the job and the run there, and
 * where this server reads it — the destination's object, or the copy kept here
 * first while it is there.
 */
function RunOrigin({ run }: { run: BackupRun }) {
  const origin = run.manifest?.origin
  return (
    <DetailList className="text-body">
      <Detail label="Imported">
        {origin ? (
          <span>
            run {origin.runId} of {origin.jobName} on{" "}
            {origin.host || "a server that did not record its name"},{" "}
            <span className="numeric">{timestamp(origin.startedAt)}</span>
          </span>
        ) : (
          "from a destination"
        )}
      </Detail>
      <Detail label="Read from">
        {run.localCopy ? (
          <span className="font-mono text-xs break-all">{run.localCopy}, else the destination</span>
        ) : (
          "the destination, on every restore"
        )}
      </Detail>
    </DetailList>
  )
}

/**
 * What the archive holds, listed without unpacking it. Entries can be ticked
 * and restored on their own — the way back for the one file somebody
 * deleted, without touching the rest of the tree.
 */
function ArchiveBrowser({
  run,
  canRestore,
  onRestorePaths,
}: {
  run: BackupRun
  canRestore: boolean
  onRestorePaths: (paths: string[]) => void
}) {
  const [filter, setFilter] = useSessionState(`backups.run.${run.id}.files.filter`, "")
  const [chosen, setChosen] = useSessionState<string[]>(`backups.run.${run.id}.files.chosen`, [])
  const [anchor, setAnchor] = useState<string | null>(null)
  const entries = usePoll(
    (signal) =>
      get<BackupArchiveEntry[]>(`/backups/runs/${run.id}/contents`, { limit: 5000 }, signal),
    0,
    [run.id],
  )
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const all = entries.data ?? []
    return needle ? all.filter((e) => e.name.toLowerCase().includes(needle)) : all
  }, [entries.data, filter])

  return (
    <Panel plain>
      <PanelHeader
        title="Files"
        actions={
          <>
            {entries.data && (
              <span className="numeric text-hint text-muted-foreground">
                {entries.data.length} entries
                {entries.data.length >= 5000 && " (first 5000)"}
              </span>
            )}
            {canRestore && chosen.length > 0 && (
              <Button size="xs" variant="ghost" onClick={() => setChosen([])}>
                Clear selection
              </Button>
            )}
            {canRestore && chosen.length > 0 && (
              <Button size="xs" onClick={() => onRestorePaths(chosen)}>
                <CloudDownload />
                Restore {chosen.length} selected…
              </Button>
            )}
          </>
        }
      />
      <PanelBody className="space-y-2">
        <SearchInput
          dense
          data-workspace-search
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter by path"
          aria-label="Filter archive entries"
          containerClassName="sm:w-full"
        />
        {canRestore && (
          <p className="text-hint text-muted-foreground">
            Shift+click or Shift+↑/↓ selects a range. Ctrl/⌘+A selects visible entries; Escape
            clears selection.
          </p>
        )}
        {entries.loading && !entries.data && <LoadingRows rows={4} />}
        {entries.error && <FormNote tone="danger">{entries.error.message}</FormNote>}
        {entries.data && (
          <ul
            data-workspace-scroll
            onKeyDown={(event) => {
              if (!canRestore) return
              const names = visible.slice(0, 1000).map((entry) => entry.name)
              const at = names.indexOf((event.target as HTMLElement).dataset.workspaceItem ?? "")
              if (event.key === "Escape" && chosen.length) {
                event.preventDefault()
                setChosen([])
              } else if (
                (event.ctrlKey || event.metaKey) &&
                event.key.toLowerCase() === "a" &&
                at >= 0
              ) {
                event.preventDefault()
                setChosen(names)
              } else if (
                event.shiftKey &&
                ["ArrowDown", "ArrowUp"].includes(event.key) &&
                at >= 0
              ) {
                event.preventDefault()
                const next = Math.max(
                  0,
                  Math.min(names.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)),
                )
                const from = anchor && names.includes(anchor) ? anchor : names[at]
                setAnchor(from)
                setChosen((current) => rangeSelection(names, current, from, names[next]))
                event.currentTarget
                  .querySelectorAll<HTMLElement>("[data-workspace-item]")
                  [next]?.focus()
              }
            }}
            className="-mx-3 max-h-80 divide-y divide-hairline overflow-y-auto px-3 font-mono text-xs"
          >
            {visible.slice(0, 1000).map((entry) => (
              <li
                key={entry.name}
                className="flex min-w-0 items-center gap-2.5 py-1"
                onClickCapture={(event) => {
                  if (!canRestore || !(event.target as HTMLElement).closest("[role='checkbox']"))
                    return
                  const names = visible.slice(0, 1000).map((entry) => entry.name)
                  if (event.shiftKey && anchor !== null && names.includes(anchor)) {
                    event.preventDefault()
                    event.stopPropagation()
                    setChosen((current) => rangeSelection(names, current, anchor, entry.name))
                  }
                  setAnchor(entry.name)
                }}
              >
                {canRestore ? (
                  <Checkbox
                    data-workspace-item={entry.name}
                    data-workspace-name={entry.name}
                    checked={chosen.includes(entry.name)}
                    onCheckedChange={(checked) =>
                      setChosen((current) =>
                        checked
                          ? [...new Set([...current, entry.name])]
                          : current.filter((name) => name !== entry.name),
                      )
                    }
                    aria-label={`Select ${entry.name}`}
                  />
                ) : null}
                {/* Drawn as what it is, the file manager's own marks: a folder
                    as a folder, a config file as its format. */}
                <FileIcon
                  entry={{
                    name: entry.name.split("/").pop() || entry.name,
                    isDir: entry.isDir,
                    isSymlink: false,
                  }}
                  className="size-4"
                />
                <span className="min-w-0 flex-1 truncate">
                  {entry.name}
                  {entry.isDir && "/"}
                </span>
                <span className="numeric shrink-0 text-muted-foreground">
                  {entry.isDir ? "" : bytes(entry.size)}
                </span>
              </li>
            ))}
            {visible.length === 0 && (
              <li className="py-3 text-center text-muted-foreground">Nothing matches.</li>
            )}
          </ul>
        )}
      </PanelBody>
    </Panel>
  )
}

/**
 * Where the files go back to. A directory of the operator's choosing is the
 * safe default — the archive unpacks under it with each source in its own
 * tree. Putting everything back where it came from is the recovery, and it
 * overwrites the live trees, so it asks for ordinary confirmation.
 */
function RestoreFilesDialog({
  run,
  paths,
  confirm,
  onOpenChange,
  onDone,
}: {
  run: BackupRun
  paths: string[]
  confirm: Confirm
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const sources = run.manifest?.sources ?? []
  const canInPlace = Boolean(run.manifest?.complete) && sources.length > 0
  const [mode, setMode] = useState<"directory" | "in-place">("directory")
  const [destination, setDestination] = useState("")
  const inPlace = mode === "in-place"
  // Where each source goes on this host and what has to be made first — a
  // volume Docker does not have, a directory that is not there — read from
  // the manifest before anything is confirmed. On another host than the one
  // that took the backup, that is most of what the restore does.
  const plan = usePoll(
    (signal) =>
      inPlace
        ? get<{ targets: BackupRestoreTarget[] }>(
            `/backups/runs/${run.id}/restore-plan`,
            paths.length > 0 ? { path: paths } : undefined,
            signal,
          )
        : Promise.resolve({ targets: [] as BackupRestoreTarget[] }),
    0,
    [run.id, inPlace, paths.join("\n")],
  )
  // A plan that cannot be read leaves the restore as it was before plans:
  // every recorded source written back over its path, which the server still
  // makes when it is missing.
  const fallback = sources.map((source): BackupRestoreTarget => ({
    archivePath: source.archivePath,
    path: source.path,
    target: source.path,
    kind: source.kind ?? "path",
    volume: source.volume,
    exists: true,
  }))
  const targets: BackupRestoreTarget[] = Array.isArray(plan.data?.targets)
    ? plan.data.targets
    : plan.data || plan.error
      ? fallback
      : []
  const refused = targets.filter((target) => target.refused)
  const ready = inPlace
    ? canInPlace && Boolean(plan.data || plan.error) && refused.length === 0
    : destination.trim().length > 0

  const submit = () => {
    onOpenChange(false)
    void confirm({
      title: inPlace ? "Put the files back where they came from" : "Restore into a directory",
      confirmLabel: "Restore",
      workingLabel: "Restoring files from the backup…",
      description: inPlace ? (
        <div className="space-y-2">
          {targets.some((target) => target.exists) && (
            <>
              <p className="text-destructive">
                Overwrites the live files under{" "}
                {targets.filter((target) => target.exists).length === 1
                  ? "this path"
                  : "these paths"}
                {paths.length > 0 ? ` for the ${paths.length} selected entries` : ""}:
              </p>
              <ul className="space-y-0.5 font-mono text-xs">
                {targets
                  .filter((target) => target.exists)
                  .map((target) => (
                    <li key={target.archivePath} className="truncate">
                      {target.target}
                    </li>
                  ))}
              </ul>
            </>
          )}
          {targets.some((target) => target.creates) && (
            <>
              <p>Makes on this server first:</p>
              <ul className="space-y-0.5 font-mono text-xs">
                {targets
                  .filter((target) => target.creates)
                  .map((target) => (
                    <li key={target.archivePath} className="truncate">
                      {target.creates === "volume"
                        ? `volume ${target.volume}`
                        : `${target.target} and the directories above it`}
                    </li>
                  ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <p>
          Unpacks {paths.length > 0 ? `${paths.length} selected entries` : "the archive"} into{" "}
          <span className="font-mono">{destination.trim()}</span>, overwriting files that already
          exist there.
        </p>
      ),
      action: async (confirmation) => {
        const res = await post<BackupRestoreResult>(
          `/backups/runs/${run.id}/restore`,
          { destination: inPlace ? undefined : destination.trim(), inPlace, paths },
          { confirm: confirmation },
        )
        notify.success(`Restored ${res.entries} entries (${bytes(res.bytes)})`, {
          description: [
            (res.targets ?? [res.destination]).join(", "),
            res.created?.length ? `Made ${res.created.join(", ")}` : "",
          ]
            .filter(Boolean)
            .join(". "),
        })
        onDone()
      },
    })
  }

  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title={`Restore files from run ${run.id}`}
      description="Choose where the files go: a directory of your choosing, or their original paths."
      footer={
        <Button onClick={submit} disabled={!ready}>
          Continue
        </Button>
      }
    >
      <div className="space-y-4">
        {paths.length > 0 && (
          <div className="space-y-1">
            <p className="eyebrow">Restoring {paths.length} selected</p>
            <ul className="max-h-24 overflow-y-auto font-mono text-xs text-muted-foreground">
              {paths.map((p) => (
                <li key={p} className="truncate">
                  {p}
                </li>
              ))}
            </ul>
          </div>
        )}
        <Field label="Where" htmlFor="restore-mode">
          <Select value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
            <SelectTrigger id="restore-mode" size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="directory">Into a directory I choose</SelectItem>
              <SelectItem value="in-place" disabled={!canInPlace}>
                Back where the files came from
              </SelectItem>
            </SelectContent>
          </Select>
        </Field>
        {inPlace ? (
          <div className="space-y-1.5">
            <FormNote tone="warning">
              Each source tree is written back over its original path. Anything changed there since
              the backup is replaced; what is not there is made first.
            </FormNote>
            {plan.error && (
              <FormNote>
                What this server lacks could not be read ({plan.error.message}); anything missing is
                made as the files are written.
              </FormNote>
            )}
            {plan.loading && !plan.data && <LoadingRows rows={2} />}
            <ul className="space-y-1 text-xs" aria-label="Where each source goes">
              {targets.map((target) => (
                <li key={target.archivePath} className="min-w-0">
                  <span className="block truncate font-mono">
                    {target.archivePath} →{" "}
                    {target.creates === "volume" ? `volume ${target.volume}` : target.target}
                  </span>
                  <span
                    className={cn(
                      "text-hint",
                      target.refused
                        ? "text-destructive"
                        : target.exists
                          ? "text-warning"
                          : "text-muted-foreground",
                    )}
                  >
                    {target.refused
                      ? target.refused
                      : target.creates === "volume"
                        ? "not on this server: the volume is made through Docker with the labels it had"
                        : target.creates === "directory"
                          ? "not on this server: made with the directories above it"
                          : target.kind === "volume"
                            ? `overwrites volume ${target.volume}`
                            : "overwrites what is there"}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Field
            label="Destination directory"
            htmlFor="restore-dest"
            hint="Each source unpacks under its own source-NNNN folder here. A scratch directory is the safe first move."
          >
            <Input
              id="restore-dest"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              placeholder="/srv/restore"
              className="font-mono text-body"
            />
          </Field>
        )}
        {!canInPlace && (
          <FormNote>
            This archive has no manifest, so it can only be restored into a directory.
          </FormNote>
        )}
      </div>
    </Modal>
  )
}

/**
 * Loads one of the run's native database dumps back into its saved
 * connection. The default target is the dumped database itself; a drill
 * names another database on the same server so the live one is never
 * touched. The operator types the target database's name, because this
 * overwrites data.
 */
function RestoreDatabaseDialog({
  run,
  connectionId: chosen,
  confirm,
  onOpenChange,
  onDone,
}: {
  run: BackupRun
  /** The dump to open on, handed over from elsewhere; the first otherwise. */
  connectionId?: number
  confirm: Confirm
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const dumps = run.manifest?.databaseDumps ?? []
  const [connectionId, setConnectionId] = useState(
    String(
      dumps.find((dump) => dump.connectionId === chosen)?.connectionId ??
        dumps[0]?.connectionId ??
        "",
    ),
  )
  const [database, setDatabase] = useState("")
  // An imported run's dumps were taken of another server's connections: the
  // dump is picked by where it lies in the archive, and goes into one of this
  // server's saved connections of the same engine.
  const imported = Boolean(run.imported)
  const [dumpPath, setDumpPath] = useState(dumps[0]?.archivePath ?? "")
  const [into, setInto] = useState("")
  const connections = usePoll(
    (signal) =>
      imported ? get<DbConnection[]>("/databases/", undefined, signal) : Promise.resolve([]),
    0,
    [imported],
  )
  const importedDump = dumps.find((dump) => dump.archivePath === dumpPath)
  const candidates = (connections.data ?? []).filter(
    (connection) => connection.driver === importedDump?.driver,
  )
  const intoConnection = candidates.find((connection) => String(connection.id) === into)
  const selected = imported
    ? importedDump && intoConnection
      ? { ...importedDump, connectionId: intoConnection.id, name: intoConnection.name }
      : undefined
    : dumps.find((dump) => String(dump.connectionId) === connectionId)
  const target = database.trim() || (imported ? intoConnection?.database : selected?.database) || ""
  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title={`Restore a database from run ${run.id}`}
      description="Pick the dump and the database it goes back into."
      footer={
        <Button
          variant="destructive"
          disabled={!selected || !target}
          onClick={() => {
            if (!selected) return
            onOpenChange(false)
            void confirm({
              title: `Restore ${selected.name} into ${target}`,
              confirmLabel: "Restore database",
              workingLabel: `Restoring ${target} from the backup…`,
              description: (
                <p>
                  The <span className="font-mono">{selected.method}</span> dump of{" "}
                  <span className="font-mono">{selected.database}</span> ({bytes(selected.bytes)})
                  replaces the contents of <span className="font-mono">{target}</span> on{" "}
                  {selected.name}. Review the target before restoring.
                </p>
              ),
              action: async (confirmation) => {
                const res = await post<{ output: string }>(
                  `/backups/runs/${run.id}/restore-database`,
                  {
                    connectionId: selected.connectionId,
                    database: database.trim() || undefined,
                    dump: imported ? selected.archivePath : undefined,
                  },
                  { confirm: confirmation },
                )
                notify.success(`Restored ${selected.name} into ${target}`, {
                  description: res.output || undefined,
                })
                onDone()
              },
            })
          }}
        >
          Continue
        </Button>
      }
    >
      <div className="space-y-4">
        {imported ? (
          <>
            <Field label="Database dump" htmlFor="restore-db-dump">
              <Select
                value={dumpPath}
                onValueChange={(value) => {
                  setDumpPath(value)
                  setInto("")
                }}
              >
                <SelectTrigger id="restore-db-dump" size="sm" className="w-full">
                  <SelectValue placeholder="Choose a dump" />
                </SelectTrigger>
                <SelectContent>
                  {dumps.map((dump) => (
                    <SelectItem key={dump.archivePath} value={dump.archivePath}>
                      {dump.name} · {dump.driver} · {dump.database} · {bytes(dump.bytes)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              label="Into"
              htmlFor="restore-db-into"
              hint="This run was taken on another server, so its dump goes into one of this server's saved connections of the same engine."
            >
              <Select value={into} onValueChange={setInto}>
                <SelectTrigger id="restore-db-into" size="sm" className="w-full">
                  <SelectValue
                    placeholder={
                      connections.loading
                        ? "Reading the saved connections…"
                        : candidates.length === 0
                          ? `No saved ${importedDump?.driver ?? ""} connection here`
                          : "Choose a connection"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((connection) => (
                    <SelectItem key={connection.id} value={String(connection.id)}>
                      {connection.name} · {connection.database || connection.host}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </>
        ) : (
          <Field label="Database dump" htmlFor="restore-db-connection">
            <Select value={connectionId} onValueChange={setConnectionId}>
              <SelectTrigger id="restore-db-connection" size="sm" className="w-full">
                <SelectValue placeholder="Choose a dump" />
              </SelectTrigger>
              <SelectContent>
                {dumps.map((dump) => (
                  <SelectItem key={dump.connectionId} value={String(dump.connectionId)}>
                    {dump.name} · {dump.driver} · {dump.database} · {bytes(dump.bytes)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field
          label="Target database"
          htmlFor="restore-db-target"
          hint="Blank restores over the dumped database. Naming another database on the same server is the safe way to rehearse a recovery."
        >
          <Input
            id="restore-db-target"
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            placeholder={(imported ? intoConnection?.database : selected?.database) ?? ""}
            className="font-mono text-body"
          />
        </Field>
      </div>
    </Modal>
  )
}
