"use client"

import { Fact, FactLine } from "@/components/fact-line"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"

import { useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { forgetMemoryState, useMemoryState, useSessionState } from "@/lib/view-state"
import { useSearchParams } from "next/navigation"
import { Archive, CloudDownload, Plus, RefreshClockwise } from "@/components/icons"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import type {
  BackupJob,
  BackupResource,
  BackupResourceKind,
  BackupResourceReport,
  Container,
} from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { IdentityHeader } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ChoiceList } from "@/components/choice-row"
import { EmptyState, ErrorState } from "@/components/state"
import { Hold, LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type Verb } from "@/components/verbs"
import { JobDialog, type JobPrefill } from "@/components/backups/job-form"
import { CoveragePanel, type CoverageFilter } from "@/components/backups/coverage"
import { BackupKeyPanel } from "@/components/backups/backup-key"
import { KeptPeersPanel } from "@/components/backups/kept-peers"
import { ImportDialog } from "@/components/backups/import-dialog"
import { JobCard } from "@/components/backups/job-card"
import { ProtectionMap } from "@/components/backups/protection-map"
import { jobProducts, jobProject } from "@/components/backups/marks"
import { backupFacts, backupStates } from "@/components/backups/readings"
import { useJobVerbs } from "@/components/backups/job-verbs"

/**
 * The line of facts as one block. On a phone it wraps to two lines, so it
 * holds that room there from the start and the picture under it does not move
 * when the jobs are read.
 */
const FACTS = "flex min-w-0 flex-wrap content-start items-center gap-x-3 gap-y-1 max-sm:min-h-9"

/** The same room once the facts are read: a `FactLine` lays itself out. */
const FACT_LINE = "max-sm:min-h-9 [&>span]:gap-y-1"

/**
 * Backups: where this server's data goes, what needs doing, the jobs, and what
 * on this server is and is not covered. A job is its own page; a new one
 * starts from the form, or from a thing on the server that has no backup yet.
 *
 * It opens on what it is about, as a project's page does: an identity line
 * with how the jobs stand as its state (one failed, one being taken, every one
 * landed), the jobs, what they hold and the next run as its facts, New backup
 * as its command and Import behind its menu. Both sat on the Jobs title line
 * until 0.8.7, under the picture, where a page with no jobs had no place for
 * them but its empty state.
 *
 * Then **a picture of where the data goes** (`backups/protection-map`):
 * what the server has, by kind and drawn as its products, wired into this
 * server and out to every directory and bucket a job writes to, with the
 * lines in the colour of how covered each kind is and how each destination's
 * last run went, and a pulse along them while a backup is being taken. It is
 * the Notifications picture's shape, and it replaced a page that opened on a
 * list of grey rows with nothing a reader could find without reading.
 *
 * **Four readings used to open the page** — Jobs, Last backup, Next backup,
 * Stored — and took the top third of it to say what every job's own row says
 * again, so §15 pass 2 is dropped here the way `/git` drops it, by naming
 * where each went. The job count and the total stored are the identity
 * line's. The last backup is on each job's card beside its
 * name, in the colour of how it went, and on its destination in the picture;
 * the run before it and the thirteen before that are its strip. The next
 * backup is the identity line's and under each job's name. Cards
 * retain recorded outcomes and their operation controls.
 *
 * The things on the server are drawn as the products they are, and so are the
 * jobs (by what they cover) and where they write, which is why the page polls
 * the container list: a volume's coverage names the containers that mount it,
 * and it is their images that say what it holds.
 *
 * **Import from a destination** reads what a bucket, directory, SFTP server or
 * rclone remote holds that this server did not write and takes it on as
 * imported jobs (`backups/import-dialog`): the way a fresh server, or one
 * rebuilt after a loss, gets back what its predecessor protected. An imported
 * job is a card like any other, saying where it came from instead of when it
 * next runs, and it sits after this server's own.
 */
export default function BackupsPage() {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const search = useSearchParams()
  const router = useRouter()
  // Another page can send paths here to have them backed up (`?source=`, once
  // a path; the Volumes list sends every volume it has chosen): the form opens
  // with them already in it, and the address is cleaned so a reload does not
  // open it again. Joined into one string, so the effect below runs once per
  // address rather than once per render of a new array.
  const incoming = search.getAll("source").join("\u0000")
  // A deployment's Databases settings sends a linked connection here when no
  // job dumps it: the form opens on the coverage entry for that database,
  // which already carries the native dump as its suggestion.
  const incomingDatabase = search.get("database")
  // `?job=` opened a sheet here until 2026-09-21, and a deployment's Databases
  // settings still links a job that way from anywhere it is deployed.
  const incomingJob = search.get("job")
  useEffect(() => {
    if (incomingJob) router.replace(`/backups/${encodeURIComponent(incomingJob)}`)
  }, [incomingJob, router])
  // The open form, and its fields in `JobDialog`, are kept in memory for the
  // tab — memory, because a destination's keys are typed into it — so a
  // look at the volume it should cover does not mean filling it in again.
  const [form, setForm] = useMemoryState<{ job?: BackupJob; prefill?: JobPrefill } | null>(
    "backups.form",
    null,
  )
  // A form opened *for* something — a path sent here, a resource to protect —
  // starts from that thing, not from whatever a form left open was holding.
  const openFor = (prefill: JobPrefill) => {
    forgetMemoryState("backups.job.new")
    setForm({ prefill })
  }
  useEffect(() => {
    if (!incoming) return
    forgetMemoryState("backups.job.new")
    setForm({ prefill: { sources: incoming.split("\u0000") } })
    const url = new URL(window.location.href)
    url.searchParams.delete("source")
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
  }, [incoming, setForm])
  const jobs = usePoll((signal) => get<BackupJob[]>("/backups/", undefined, signal), 15000)
  const coverage = usePoll(
    (signal) => get<BackupResourceReport>("/backups/resources", undefined, signal),
    60000,
  )
  // Only for the marks: without Docker the volumes and stacks keep a glyph.
  const docker = usePoll(
    (signal) => get<Container[]>("/docker/containers/", undefined, signal),
    60000,
  )
  const containers = useMemo(() => docker.data ?? [], [docker.data])
  const resources = useMemo(() => coverage.data?.resources ?? [], [coverage.data])
  const admin = can("system.admin")
  const list = useMemo(() => jobs.data ?? [], [jobs.data])
  // On the page rather than in the coverage list, because the picture above
  // narrows the list to a kind when one of its marks is pressed.
  const [filter, setFilter] = useSessionState<CoverageFilter>(
    "backups.coverage.filter",
    "unprotected",
  )
  const [kind, setKind] = useSessionState<BackupResourceKind | "all">(
    "backups.coverage.kind",
    "all",
  )
  const showKind = (next: BackupResourceKind) => {
    setFilter("all")
    setKind(next)
    document.getElementById("coverage")?.scrollIntoView({ block: "start" })
  }

  // The coverage report is what knows how to back a database up — its paths,
  // its native dump, the containers to freeze — so the form waits for it
  // rather than being filled from the id alone. Opened once: the report keeps
  // polling, and a second arrival must not reopen a form being typed into.
  const openedForDatabase = useRef("")
  useEffect(() => {
    if (!incomingDatabase) {
      openedForDatabase.current = ""
      return
    }
    if (openedForDatabase.current === incomingDatabase) return
    const resource = coverage.data?.resources?.find(
      (item) => item.kind === "database" && String(item.connectionId) === incomingDatabase,
    )
    if (!resource) return
    openedForDatabase.current = incomingDatabase
    forgetMemoryState("backups.job.new")
    setForm({ prefill: prefillFor(resource) })
    const url = new URL(window.location.href)
    url.searchParams.delete("database")
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
  }, [incomingDatabase, coverage.data, setForm])

  const refresh = () => {
    jobs.refresh()
    coverage.refresh()
  }

  const [importOpen, setImportOpen] = useState(false)

  const verbsFor = useJobVerbs({
    confirm,
    refresh,
    onEdit: (job) => setForm({ job }),
    onDeleted: refresh,
  })
  const ordered = useMemo(() => [...list].sort((a, b) => rank(a) - rank(b)), [list])
  const facts = backupFacts(list)
  const menu: Verb[] = [
    ...(admin
      ? [
          {
            key: "import",
            label: "Import from a destination…",
            icon: CloudDownload,
            run: () => setImportOpen(true),
          },
        ]
      : []),
    { key: "refresh", label: "Refresh", icon: RefreshClockwise, run: refresh },
  ]

  return (
    <Workspace name="Backup jobs" refresh={refresh} search={false}>
      <Page rise>
        <PageContext eyebrow="Protection" title="Backups" />

        <IdentityHeader
          label="About backups"
          className="border-b-0 pb-0"
          fallback={Archive}
          title="Backups"
          state={
            jobs.error && !jobs.data ? (
              <Status tone="danger" label="Not read" />
            ) : !jobs.data ? (
              <Skeleton className="h-4 w-28" />
            ) : (
              backupStates(list).map((state) => (
                <Status
                  key={state.key}
                  tone={state.tone}
                  live={state.live}
                  label={state.live ? <TextShimmer>{state.label}</TextShimmer> : state.label}
                />
              ))
            )
          }
          facts={
            jobs.error && !jobs.data ? (
              <span className={FACTS}>The jobs could not be read.</span>
            ) : !jobs.data ? (
              <span className={FACTS}>
                <Skeleton className="my-0.5 h-3 w-72 max-w-full" />
              </span>
            ) : list.length === 0 ? (
              // What there is to back up, which the picture under it draws.
              <span className={FACTS}>
                {coverage.data
                  ? `${plural(resources.length, "thing")} on this server, none backed up`
                  : "\u00a0"}
              </span>
            ) : (
              <FactLine className={FACT_LINE}>
                <Fact className="numeric">{facts.jobs}</Fact>
                <Fact className="numeric">{facts.stored}</Fact>
                {facts.next && <Fact className="numeric">{facts.next}</Fact>}
              </FactLine>
            )
          }
          command={
            admin && (
              <Button size="sm" onClick={() => setForm({})}>
                <Plus className="size-3.5" />
                New backup
              </Button>
            )
          }
          menu={<VerbMenu verbs={menu} label="Backup actions" />}
        />

        {/* On the page's own ground rather than in a frame, with no dot grid
            behind it: a wiring picture reads as one thing without either. */}
        {jobs.data && coverage.data && (
          <div className="relative animate-rise py-2 lg:py-6">
            <ProtectionMap
              jobs={ordered}
              resources={resources}
              containers={containers}
              onKind={showKind}
              onAdd={admin ? () => setForm({}) : undefined}
            />
          </div>
        )}

        {/* The picture stands on both reads and lands over the jobs, and the
            jobs land over the key and the coverage: until both have answered
            the page is its skeleton, and then it is all there at once. The
            containers are in it because the picture and a job's marks are
            drawn from them. */}
        <Hold until={!jobs.loading && !coverage.loading && !docker.loading}>
          <LoadingRows rows={3} />
        </Hold>

        {/* Only what somebody has to act on: a run that failed, a job that has
          gone quiet. What is not covered is the Coverage list's to say — a
          finding repeating its count was the same sentence twice. */}

        {jobs.error && <ErrorState error={jobs.error} onRetry={jobs.refresh} retryable />}
        {jobs.data && list.length === 0 && (
          <EmptyState
            icon={Archive}
            title="No backup jobs"
            description="A job archives directories, native database dumps and consistent SQLite snapshots on a schedule, to this server or to a bucket. Start from what the server has below, or write one from scratch."
            action={
              admin && (
                <span className="flex flex-wrap items-center justify-center gap-2">
                  <Button size="sm" onClick={() => setForm({})}>
                    <Plus className="size-4" />
                    New backup
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                    <CloudDownload className="size-4" />
                    Import from a destination…
                  </Button>
                </span>
              )
            }
          />
        )}

        {list.length > 0 && (
          <Panel plain>
            <PanelHeader
              title="Jobs"
              actions={
                <span className="flex items-center gap-3">
                  <span className="numeric text-hint text-muted-foreground">{list.length}</span>
                  <WorkspaceHelp compact />
                </span>
              }
            />
            <PanelBody flush className="pt-3">
              <ChoiceList>
                {ordered.map((job, index) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    index={index}
                    products={jobProducts(job, resources, containers)}
                    project={jobProject(job, resources)}
                    verbs={verbsFor(job)}
                    working={job.lastRun?.status === "running"}
                  />
                ))}
              </ChoiceList>
            </PanelBody>
          </Panel>
        )}

        <BackupKeyPanel
          encrypting={list.some((job) => job.encrypt)}
          importing={list.some((job) => job.imported)}
          confirm={confirm}
        />

        <KeptPeersPanel admin={admin} confirm={confirm} />

        {coverage.error && (
          <ErrorState error={coverage.error} onRetry={coverage.refresh} retryable />
        )}
        <CoveragePanel
          report={coverage.data}
          containers={containers}
          loading={coverage.loading}
          canCreate={admin && !coverage.error}
          filter={filter}
          onFilter={setFilter}
          kind={kind}
          onKind={setKind}
          onProtect={(res) => openFor(prefillFor(res))}
        />

        {form && admin && (
          <JobDialog
            job={form.job}
            prefill={form.prefill}
            resources={coverage.data?.resources ?? []}
            onOpenChange={(open) => {
              if (open) return
              setForm(null)
              forgetMemoryState("backups.job.")
            }}
            onDone={refresh}
          />
        )}
        {importOpen && admin && (
          <ImportDialog jobs={list} onOpenChange={setImportOpen} onImported={refresh} />
        )}
        {dialog}
      </Page>
    </Workspace>
  )
}

function prefillFor(res: BackupResource): JobPrefill {
  return {
    resourceKey: `${res.kind}:${res.id}`,
    name: res.suggest.name,
    sources: res.suggest.sources,
    excludes: res.suggest.excludes,
    sqlitePaths: res.suggest.sqlitePaths,
    databaseDumps: res.suggest.databaseDumps,
    pauseContainers: res.suggest.pauseContainers,
  }
}

/** The order the cards are read in: a failure, then a job gone quiet, then the rest by what runs next, paused last, imported after. */
function rank(job: BackupJob) {
  if (job.imported) return 4
  if (job.lastRun?.status === "failed") return 0
  if (!job.enabled && job.schedule) return 3
  return 2
}
