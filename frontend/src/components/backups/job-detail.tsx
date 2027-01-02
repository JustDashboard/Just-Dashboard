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
import { bytes, timestamp } from "@/lib/format"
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
import { isComposingKey } from "@/lib/keys"
import { cn } from "@/lib/utils"
import { restoreCheckStatus } from "@/lib/restore-check"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { Page, PageContext } from "@/components/page"
import { Section } from "@/components/section"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { Skeleton } from "@/components/ui/skeleton"
import { Fact, FactLine } from "@/components/fact-line"
import { Detail, DetailList } from "@/components/detail-list"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { StaleNotice } from "@/components/stale"
import { LoadingRows } from "@/components/loading"
import { HUE } from "@/components/live-figure"
import { ReadingLine, ReadingMark } from "@/components/reading-line"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { Status } from "@/components/status-dot"
import { Modal } from "@/components/modal"
import { Field, FormNote } from "@/components/form"
import { VerbActions, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { contentsLabel, scheduleLabel, targetLabel } from "@/components/backups/shared"
import { holdingReading, jobTiming } from "@/components/backups/readings"
import { LastRun } from "@/components/backups/job-card"
import {
  RunClock,
  RunContents,
  RunEncryption,
  RunHistory,
  RunLog,
} from "@/components/backups/job-runs"
import { JobMark, destinationProduct, jobProducts, jobProject } from "@/components/backups/marks"
import { ProductLogo } from "@/components/product-logo"
import { JobTakes } from "@/components/backups/job-takes"
import { FileIcon } from "@/components/file-icon"
import { useJobVerbs } from "@/components/backups/job-verbs"
import { useQuerySelection } from "@/hooks/use-query-selection"
import { PaneBack } from "@/components/phone-panes"
import { useBelow } from "@/lib/breakpoints"
import { rangeSelection } from "@/components/workspace/selection"
import { MonoValue } from "@/components/wire/mono-value"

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
 * As on Deploy Runs, the selected run and its transcript own the full width.
 * A normal Page lets the shell scroll the whole record. DetailPage would fix
 * the identity above a second scroll area on desktop. Storage totals and the
 * latest archive size sit by the job's sources, below the run they describe.
 */
export function JobPage() {
  const { job: jobId } = useParams<{ job: string }>()
  const router = useRouter()
  const { can } = useAuth()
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
  const [verifying, setVerifying] = useState<number | null>(null)
  const jobPoll = usePoll(
    (signal) => get<BackupJob>(`/backups/${jobId}`, undefined, signal),
    15000,
    [jobId],
  )
  const { confirm, dialog } = useConfirm(jobPoll)
  const runs = usePoll(
    (signal) =>
      get<{ runs: BackupRun[]; running: boolean }>(
        `/backups/${jobId}/runs`,
        { log: false },
        signal,
      ),
    5000,
    [jobId],
  )
  // The first log read keeps what is under it off the page. Opening another
  // run does not: the page would shrink under a reader who had scrolled it.
  const [logShown, setLogShown] = useState(false)
  // History refreshes more often than settings. Reflect a run starting or
  // finishing in the header and Run now as soon as the new record arrives.
  const runList = runs.data?.runs ?? []
  const latest = runList[0]
  const settings = jobPoll.data
  const job =
    settings && latest && (runs.lastSuccess ?? 0) >= (jobPoll.lastSuccess ?? 0)
      ? { ...settings, lastRun: latest }
      : settings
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
  // The archive can already be successful while the runner still holds the
  // job for an automatic restore check or retention pruning.
  const running = runs.data?.running === true || job?.lastRun?.status === "running"
  const verbs = job ? verbsFor(job, running) : []
  const askedRun = runList.find((run) => run.id === selectedId)
  // An older run can fall outside the recent history. Never offer another run's restores for it.
  const shown = search.has("run") ? askedRun : runList[0]
  const phone = useBelow("lg")
  const compactHeader = useBelow("sm")
  const opened = Boolean(askedRun)
  // The switch hides the pane that has the keyboard, the history button going
  // in and Back coming out, so the keyboard is moved with it: to the run's
  // heading once it is shown, and back to the run it came from once the list
  // is. The selection lands through the address, so this waits for that.
  const arrival = useRef<{ to: "run" } | { to: "list"; id: number } | null>(null)
  const openRun = (id: number | null) => {
    if (phone) {
      arrival.current =
        id !== null ? { to: "run" } : selectedId !== null ? { to: "list", id: selectedId } : null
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
        run: () =>
          window.open(
            downloadUrl(`/backups/runs/${run.id}/download`),
            "_blank",
            "noopener,noreferrer",
          ),
      })
    }
    return out
  }

  const products = job ? jobProducts(job, resourceList, containers) : []
  const holding = job && holdingReading(job)
  const lastArchive = runList.find((run) => run.status === "success")?.sizeBytes
  const missing = search.has("run") && !shown

  return (
    <Workspace
      name="Backups"
      stateKey={`backups.${jobId}`}
      refresh={() => {
        jobPoll.refresh()
        runs.refresh()
      }}
      escape={() => {
        if (!search.has("run")) return false
        openRun(null)
        return true
      }}
    >
      <Page rise>
        <PageContext
          back={{ href: "/backups", label: "Backups" }}
          title={job?.name ?? "Backup"}
          actions={
            <span className="max-sm:hidden">
              <WorkspaceHelp compact />
            </span>
          }
        />
        {!job ? (
          jobPoll.error ? (
            <ErrorState error={jobPoll.error} onRetry={jobPoll.refresh} />
          ) : (
            <>
              <IdentityHeader loading state command menu={false} />
              <RunLoading />
            </>
          )
        ) : (
          <>
            <JobIdentity
              job={job}
              running={running}
              compact={compactHeader}
              products={products}
              project={jobProject(job, resourceList)}
              pauses={job.pauseContainers ?? []}
              verbs={verbs}
            />
            {jobPoll.error && (
              <Notice tone="warning" title="Backup settings could not refresh">
                {jobPoll.error.message}
              </Notice>
            )}
            {runs.error && (
              <div className="min-w-0 space-y-2 wrap-anywhere">
                {runs.data ? (
                  <Notice title="Run history could not refresh" tone="warning">
                    Showing the last successful reading. {runs.error.message}
                  </Notice>
                ) : (
                  <ErrorState error={runs.error} />
                )}
                <Button size="xs" variant="outline" onClick={runs.refresh}>
                  Retry run history
                </Button>
              </div>
            )}
            {!runs.data && !runs.error && <RunLoading />}
            {runs.data && (
              <>
                {missing && (
                  <Notice tone="warning" title="Run unavailable">
                    {selectedId ? `Run ${selectedId}` : "The requested run"} is missing from this
                    job’s recent history. {runList.length > 0 && "Choose a run below."}
                  </Notice>
                )}
                {runList.length === 0 && !missing && (
                  <Section title="Runs">
                    <EmptyNote>
                      {verbs.some((verb) => verb.key === "run")
                        ? "No runs yet. Run now takes the first one."
                        : "No runs recorded yet."}
                    </EmptyNote>
                  </Section>
                )}
                {runList.length > 0 && (phone ? !opened : runList.length > 1 || missing) && (
                  <RunHistory
                    phone={phone}
                    runs={runList}
                    selectedId={shown?.id}
                    onSelect={openRun}
                  />
                )}
                {shown && (!phone || opened) && (
                  <RunInspector
                    key={shown.id}
                    onBack={() => openRun(null)}
                    run={shown}
                    holdForLog={!logShown}
                    onLog={() => setLogShown(true)}
                    verbs={runVerbs(shown)}
                    onBrowse={() => setSelectedId(shown.id)}
                    onRestorePaths={(paths) => setRestore({ run: shown, paths })}
                    canRestore={can("destructive") && shown.status === "success"}
                  />
                )}
              </>
            )}
            {holding && (runs.data || runs.error) && (!phone || !opened) && (
              <div className="grid min-w-0 items-start gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-10 xl:grid-cols-2">
                <Section title="Backup sources">
                  <JobTakes job={job} resources={resourceList} containers={containers} />
                  {job.excludes.length > 0 && (
                    <div className="min-w-0 space-y-2">
                      <h3 className="eyebrow">Excludes</h3>
                      <ul className="min-w-0 space-y-0.5 font-id text-xs wrap-anywhere text-muted-foreground">
                        {job.excludes.map((path) => (
                          <li key={path}>{path}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </Section>
                <Section title="Storage">
                  <ReadingLine
                    className="min-h-0 px-0 py-0"
                    mark={<ReadingMark glyph={Archive} hue={HUE.disk} />}
                    name="Holding"
                    hint={holding.hint}
                  >
                    {holding.words}
                  </ReadingLine>
                  <DetailList className="wrap-anywhere">
                    <Detail label="Destination" mono={job.targetKind === "local"}>
                      {targetLabel(job, { includePrefix: true })}
                    </Detail>
                    {compactHeader && (
                      <Detail label={job.imported ? "Origin" : "Schedule"}>
                        <JobSchedule job={job} running={running} />
                      </Detail>
                    )}
                    {lastArchive !== undefined && (
                      <Detail label="Last archive">{bytes(lastArchive)}</Detail>
                    )}
                    {job.encrypt && (
                      <Detail label="Encryption">This server&apos;s backup key</Detail>
                    )}
                    {job.pauseContainers?.length ? (
                      <Detail label="Pauses" mono>
                        {job.pauseContainers.join(", ")}
                      </Detail>
                    ) : null}
                  </DetailList>
                </Section>
              </div>
            )}
          </>
        )}
      </Page>
      {dialog}

      {restore && (
        <RestoreFilesDialog
          run={restore.run}
          paths={restore.paths}
          runs={runs}
          onOpenChange={(open) => !open && setRestore(null)}
        />
      )}
      {restoreDatabase && (
        <RestoreDatabaseDialog
          run={restoreDatabase.run}
          connectionId={restoreDatabase.connectionId}
          runs={runs}
          onOpenChange={(open) => !open && setRestoreDatabase(null)}
        />
      )}
    </Workspace>
  )
}

function RunLoading() {
  return (
    <div className="min-w-0 space-y-3" aria-busy="true">
      <header className="flex min-h-6 items-center">
        <h2 className="text-title font-semibold">Runs</h2>
      </header>
      <div className="grid grid-cols-1 gap-2 lg:grid-cols-3 lg:gap-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-20.5 rounded-choice lg:h-24 lg:max-xl:nth-[n+4]:hidden" />
        ))}
      </div>
    </div>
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

/** The phone header can drop whole facts. Keep the full schedule with Storage there. */
function JobSchedule({ job, running }: { job: BackupJob; running: boolean }) {
  if (job.imported || !job.schedule) return jobTiming(job)
  return (
    <>
      {scheduleLabel(job.schedule)}
      {job.enabled ? (
        <>
          {" · "}
          <span>{jobTiming(job)}</span>
        </>
      ) : (
        running && " · schedule paused"
      )}
    </>
  )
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
  running,
  compact,
  products,
  project,
  pauses,
  verbs,
}: {
  job: BackupJob
  running: boolean
  compact: boolean
  products: string[]
  project?: number
  pauses: string[]
  verbs: Verb[]
}) {
  return (
    <IdentityHeader
      label={`About ${job.name}`}
      className="wrap-anywhere"
      logo={<JobTile products={products} project={project} />}
      title={job.name}
      state={running ? <Status state="running" label="running now" /> : <LastRun job={job} />}
      facts={
        <>
          {/* What it takes, without the count of containers it pauses:
              they are named after where it writes. */}
          <Fact>{contentsLabel({ ...job, pauseContainers: undefined })}</Fact>
          <Fact product={destinationProduct(job)} mono={job.targetKind === "local"}>
            {targetLabel(job)}
          </Fact>
          {!compact && (
            <Fact>
              <JobSchedule job={job} running={running} />
            </Fact>
          )}
          {pauses.length > 0 && (
            <Fact>
              pauses <span className="mx-0.5 font-id">{pauses.join(", ")}</span> while it archives
            </Fact>
          )}
          {job.encrypt && <Fact>encrypted with this server&apos;s backup key</Fact>}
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
 * Run actions and evidence always use the same record, including when the
 * newest run changes while an older archive is open.
 */
function RunInspector({
  run,
  holdForLog,
  onLog,
  verbs,
  canRestore,
  onBrowse,
  onRestorePaths,
  onBack,
}: {
  /** On a phone, back to the runs it was opened from. */
  onBack: () => void
  run: BackupRun
  holdForLog: boolean
  onLog: () => void
  verbs: Verb[]
  canRestore: boolean
  onBrowse: () => void
  onRestorePaths: (paths: string[]) => void
}) {
  const [showFiles, setShowFiles] = useSessionState(`backups.run.${run.id}.files.open`, false)
  const verification = run.restoreVerification
  return (
    <section
      aria-label={`Run ${run.id}`}
      className="min-w-0 animate-rise space-y-5 wrap-anywhere max-lg:space-y-4"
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
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          {/* Where the keyboard lands when a phone opens the run, so it is
              read first; Back is one Shift+Tab away. Reached only from
              script, so it draws no ring and is no stop of its own. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h2 data-run-heading tabIndex={-1} className="text-title font-semibold outline-none">
              Run {run.id}
            </h2>
            <Status
              announce="Backup state"
              state={run.status}
              tone={run.status === "failed" ? "danger" : undefined}
            />
            <RunClock run={run} />
          </div>
          <FactLine className="text-xs text-muted-foreground">
            <Fact className="numeric">{timestamp(run.startedAt)}</Fact>
            <Fact>{run.imported ? "imported" : run.trigger.replaceAll("_", " ")}</Fact>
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
        {run.status === "success" && (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              aria-expanded={showFiles}
              onClick={() => {
                if (!showFiles) onBrowse()
                setShowFiles(!showFiles)
              }}
            >
              <FolderOpen />
              {showFiles ? "Hide files" : "Browse files"}
            </Button>
            <VerbActions verbs={verbs} menuLabel={`More actions for run ${run.id}`} />
          </div>
        )}
      </header>

      {showFiles && run.status === "success" && (
        <ArchiveBrowser run={run} canRestore={canRestore} onRestorePaths={onRestorePaths} />
      )}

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
            <p className="font-id text-hint wrap-anywhere text-muted-foreground">
              <MonoValue value={verification.applicationImage} />
            </p>
          )}
        </div>
      )}

      <RunOutput run={run} hold={holdForLog} onLog={onLog} />
      {run.manifest && <RunContents manifest={run.manifest} />}
      {run.manifest?.encryption && <RunEncryption encryption={run.manifest.encryption} />}
      {run.imported && <RunOrigin run={run} />}
      {run.artifact && (
        <DetailList>
          <Detail label="Archive" mono className="wrap-anywhere">
            {run.artifact}
          </Detail>
        </DetailList>
      )}
    </section>
  )
}

/**
 * The open run's log, which the polled list of runs leaves out. It is written
 * when the run ends, and seldom added to after that.
 */
function RunOutput({ run, hold, onLog }: { run: BackupRun; hold: boolean; onLog: () => void }) {
  const running = run.status === "running"
  const output = usePoll(
    (signal) => get<{ log: string }>(`/backups/runs/${run.id}/log`, undefined, signal),
    15000,
    [run.id, running],
    { enabled: !running },
  )
  const settled = !output.loading
  useEffect(() => {
    if (settled) onLog()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- said once, when it settles
  }, [settled])
  if (running) return <RunLog log="" running />
  if (output.data) {
    return (
      <>
        <StaleNotice
          reading="backup log"
          error={output.error}
          lastSuccess={output.lastSuccess}
          refresh={output.refresh}
          verb="Retry backup log"
        />
        <RunLog log={output.data.log} running={false} />
      </>
    )
  }
  if (output.error)
    return <ErrorState what="the backup log" error={output.error} onRetry={output.refresh} />
  return <LoadingRows rows={3} hold={hold} label="Loading the backup log" />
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
          <span className="font-id wrap-anywhere">{run.localCopy}, else the destination</span>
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
    <Panel
      onKeyDown={(event) => {
        // The filter consumes Escape first. From an empty field or the list,
        // clear the file selection before letting the workspace leave the run.
        if (event.key !== "Escape" || event.defaultPrevented || isComposingKey(event.nativeEvent))
          return
        if (canRestore && chosen.length) {
          event.preventDefault()
          setChosen([])
        }
      }}
    >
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
              <Button size="xs" variant="outline" onClick={() => onRestorePaths(chosen)}>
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
          clearable
          stopEscape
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
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && at >= 0) {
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
            className="divide-y divide-hairline font-id text-xs"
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
                <span className="min-w-0 flex-1 wrap-anywhere">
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
  runs,
  onOpenChange,
}: {
  run: BackupRun
  paths: string[]
  /** The read `run` is a row of. */
  runs: { refresh: () => void }
  onOpenChange: (open: boolean) => void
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

  const { confirm, dialog } = useConfirm([runs, plan], targets)
  const submit = () => {
    confirm((targets) => ({
      title: inPlace ? "Put the files back where they came from" : "Restore into a directory",
      confirmLabel: "Restore",
      onDone: () => onOpenChange(false),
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
              <ul className="space-y-0.5 font-id text-xs">
                {targets
                  .filter((target) => target.exists)
                  .map((target) => (
                    <li key={target.archivePath} className="wrap-anywhere">
                      {target.target}
                    </li>
                  ))}
              </ul>
            </>
          )}
          {targets.some((target) => target.creates) && (
            <>
              <p>Makes on this server first:</p>
              <ul className="space-y-0.5 font-id text-xs">
                {targets
                  .filter((target) => target.creates)
                  .map((target) => (
                    <li key={target.archivePath} className="wrap-anywhere">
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
          <MonoValue value={destination.trim()} />, overwriting files that already exist there.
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
        runs.refresh()
      },
    }))
  }

  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title={`Restore files from run ${run.id}`}
      description="Choose where the files go: a directory of your choosing, or their original paths."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!ready}>
            Continue
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {paths.length > 0 && (
          <div className="space-y-1">
            <p className="eyebrow">Restoring {paths.length} selected</p>
            <ul className="max-h-24 overflow-y-auto font-id text-xs text-muted-foreground">
              {paths.map((p) => (
                <li key={p} className="wrap-anywhere">
                  {p}
                </li>
              ))}
            </ul>
          </div>
        )}
        <Field label="Where" htmlFor="restore-mode">
          <Select
            value={mode}
            onValueChange={(v) => setMode(v as typeof mode)}
            id="restore-mode"
            size="sm"
            className="w-full"
          >
            <SelectItem value="directory">Into a directory I choose</SelectItem>
            <SelectItem value="in-place" disabled={!canInPlace}>
              Back where the files came from
            </SelectItem>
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
                  <span className="block font-id wrap-anywhere">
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
              className="font-id text-body"
            />
          </Field>
        )}
        {!canInPlace && (
          <FormNote>
            This archive has no manifest, so it can only be restored into a directory.
          </FormNote>
        )}
      </div>
      {dialog}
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
  runs,
  onOpenChange,
}: {
  run: BackupRun
  /** The dump to open on, handed over from elsewhere; the first otherwise. */
  connectionId?: number
  /** The read `run` is a row of. */
  runs: { refresh: () => void }
  onOpenChange: (open: boolean) => void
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
  const { confirm, dialog } = useConfirm([runs, connections])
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
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!selected || !target}
            onClick={() => {
              if (!selected || !target) return
              void confirm({
                title: `Restore ${selected.name} into ${target}`,
                confirmLabel: "Restore database",
                onDone: () => onOpenChange(false),
                workingLabel: `Restoring ${target} from the backup…`,
                description: (
                  <p className="wrap-anywhere">
                    The <span className="font-id">{selected.method}</span> dump of{" "}
                    <span className="font-id">{selected.database}</span> ({bytes(selected.bytes)})
                    replaces the contents of <span className="font-id">{target}</span> on{" "}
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
                  runs.refresh()
                },
              })
            }}
          >
            Continue
          </Button>
        </>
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
                id="restore-db-dump"
                size="sm"
                className="w-full"
                placeholder="Choose a dump"
              >
                {dumps.map((dump) => (
                  <SelectItem key={dump.archivePath} value={dump.archivePath}>
                    {dump.name} · {dump.driver} · {dump.database} · {bytes(dump.bytes)}
                  </SelectItem>
                ))}
              </Select>
            </Field>
            <Field
              label="Into"
              htmlFor="restore-db-into"
              hint="This run was taken on another server, so its dump goes into one of this server's saved connections of the same engine."
            >
              <Select
                value={into}
                onValueChange={setInto}
                id="restore-db-into"
                size="sm"
                className="w-full"
                placeholder={
                  connections.loading
                    ? "Reading the saved connections…"
                    : candidates.length === 0
                      ? `No saved ${importedDump?.driver ?? ""} connection here`
                      : "Choose a connection"
                }
              >
                {candidates.map((connection) => (
                  <SelectItem key={connection.id} value={String(connection.id)}>
                    {connection.name} · {connection.database || connection.host}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          </>
        ) : (
          <Field label="Database dump" htmlFor="restore-db-connection">
            <Select
              value={connectionId}
              onValueChange={setConnectionId}
              id="restore-db-connection"
              size="sm"
              className="w-full"
              placeholder="Choose a dump"
            >
              {dumps.map((dump) => (
                <SelectItem key={dump.connectionId} value={String(dump.connectionId)}>
                  {dump.name} · {dump.driver} · {dump.database} · {bytes(dump.bytes)}
                </SelectItem>
              ))}
            </Select>
          </Field>
        )}
        <Field
          label="Target database"
          htmlFor="restore-db-target"
          hint={
            imported
              ? "Leave blank to use the selected connection’s database. Use a separate database for a recovery drill."
              : "Leave blank to replace the original database. Use a separate database for a recovery drill."
          }
        >
          <Input
            id="restore-db-target"
            value={database}
            onChange={(e) => setDatabase(e.target.value)}
            placeholder={(imported ? intoConnection?.database : selected?.database) ?? ""}
            className="font-id text-body"
          />
        </Field>
      </div>
      {dialog}
    </Modal>
  )
}
