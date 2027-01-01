"use client"

import { useEffect, useMemo } from "react"
import Link from "@/components/link"
import { useRouter, useSearchParams } from "next/navigation"
import { Archive, CloudDownload, Plus, RefreshClockwise } from "@/components/icons"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import type { BackupJob, BackupResourceKind, BackupResourceReport, Container } from "@/lib/types"
import { useSessionState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { Fact, FactLine } from "@/components/fact-line"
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
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { CoveragePanel, type CoverageFilter } from "@/components/backups/coverage"
import { BackupKeyPanel } from "@/components/backups/backup-key"
import { KeptPeersPanel } from "@/components/backups/kept-peers"
import { JobCard } from "@/components/backups/job-card"
import { jobProducts, jobProject } from "@/components/backups/marks"
import { backupFacts, backupStates } from "@/components/backups/readings"
import { useJobVerbs } from "@/components/backups/job-verbs"

/**
 * The line of facts as one block. On a phone it wraps to two lines, so it
 * holds that room there from the start and the jobs under it do not move
 * when they are read.
 */
const FACTS = "flex min-w-0 flex-wrap content-start items-center gap-x-3 gap-y-1 max-sm:min-h-9"

/** The same room once the facts are read: a `FactLine` lays itself out. */
const FACT_LINE = "max-sm:min-h-9 [&>span]:gap-y-1"

/**
 * Backups, in the order a person asks about them: how they stand, the jobs,
 * what on this server no job covers, and then the two things that are set up
 * once (the key the archives are sealed with, the servers this one keeps
 * copies for).
 *
 * It opens on what it is about, as a project's page does: an identity line
 * with how the jobs stand as its state (one failed, one being taken, every one
 * landed), the jobs, what they hold, the next run and whether any copy leaves
 * this server as its facts, New backup as its command and Import behind its
 * menu.
 *
 * **A wiring picture stood between that line and the jobs** until 11 Dec 2026
 * (`ProtectionMap`: every kind of thing on the server wired through this
 * server to every destination). The operator had it removed: it took the top
 * half of the page to say what the jobs and the coverage list under it say
 * in words, and it pushed the jobs, which are what the page is for, below
 * the fold. What it knew that nothing else said, whether any copy is kept
 * off this server, is now one of the facts.
 *
 * **Coverage comes straight after the jobs** rather than after the key and
 * the kept servers: it is the page's list of things to do, and it sat at the
 * very bottom, under two blocks most installs never touch.
 *
 * A job is its own page, and so is making one: New backup and a thing
 * nothing covers both open `/backups/new`, three questions rather than the
 * dialog of thirty controls this page used to open over itself. `?source=`
 * and `?database=`, which other pages still link, are passed on to it.
 *
 * The four former headline readings took up a third of the page.
 * The identity line now gives the job count, total stored and next
 * backup (§15 pass 2). Each card shows its last result beside the
 * job name, its previous fourteen runs in the strip and its next
 * backup under the name.
 *
 * The things on the server are drawn as the products they are, and so are the
 * jobs (by what they cover), which is why the page polls the container list:
 * a volume's coverage names the containers that mount it, and it is their
 * images that say what it holds.
 *
 * **Import from a destination** reads what a bucket, directory, SFTP server or
 * rclone remote holds that this server did not write and takes it on as
 * imported jobs (`backups/import-backup`): the way a fresh server, or one
 * rebuilt after a loss, gets back what its predecessor protected. An imported
 * job is a card like any other, saying where it came from instead of when it
 * next runs, and it sits after this server's own.
 */
export default function BackupsPage() {
  const { can } = useAuth()
  const search = useSearchParams()
  const router = useRouter()
  // `?job=` opened a sheet here until 2026-09-21, and `?source=` and
  // `?database=` opened the form over this page until 2026-12-11. Links to all
  // three are still out there (a deployment's settings, a volume's menu, a
  // database's alerts), so each is sent on to the page that answers it now.
  const incomingJob = search.get("job")
  const incoming = search.get("source")
  const incomingDatabase = search.get("database")
  useEffect(() => {
    if (incomingJob) router.replace(`/backups/${encodeURIComponent(incomingJob)}`)
    else if (incoming) router.replace(`/backups/new?source=${encodeURIComponent(incoming)}`)
    else if (incomingDatabase)
      router.replace(`/backups/new?database=${encodeURIComponent(incomingDatabase)}`)
  }, [incomingJob, incoming, incomingDatabase, router])

  const jobs = usePoll((signal) => get<BackupJob[]>("/backups/", undefined, signal), 15000)
  const { confirm, dialog } = useConfirm(jobs)
  const coverage = usePoll(
    (signal) => get<BackupResourceReport>("/backups/resources", undefined, signal),
    60000,
  )
  // Only for the marks: without Docker the volumes and stacks keep a glyph.
  const docker = usePoll(
    (signal) => get<Container[]>("/docker/containers/", { view: "summary" }, signal),
    60000,
    [],
    { key: "/docker/containers/?view=summary" },
  )
  const containers = useMemo(() => docker.data ?? [], [docker.data])
  const resources = useMemo(() => coverage.data?.resources ?? [], [coverage.data])
  const admin = can("system.admin")
  const list = useMemo(() => jobs.data ?? [], [jobs.data])
  const [filter, setFilter] = useSessionState<CoverageFilter>(
    "backups.coverage.filter",
    "unprotected",
  )
  const [kind, setKind] = useSessionState<BackupResourceKind | "all">(
    "backups.coverage.kind",
    "all",
  )

  const refresh = () => {
    jobs.refresh()
    coverage.refresh()
  }

  const verbsFor = useJobVerbs({
    confirm,
    refresh,
    onEdit: (job) => router.push(`/backups/${job.id}/edit`),
    onDeleted: refresh,
  })
  const ordered = useMemo(() => [...list].sort((a, b) => rank(a) - rank(b)), [list])
  const facts = backupFacts(list)
  const empty = Boolean(jobs.data && list.length === 0)
  const menu: VerbSpec[] = [
    ...(admin
      ? [
          {
            key: "import",
            label: "Import from a destination…",
            icon: CloudDownload,
            href: "/backups/import",
            internal: true,
          },
        ]
      : []),
    { key: "refresh", label: "Refresh", icon: RefreshClockwise, run: refresh },
  ]

  return (
    <Workspace name="Backup jobs" refresh={refresh} search={false}>
      <Page rise>
        <PageContext title="Backups" />

        <IdentityHeader
          label="About backups"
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
                  label={
                    state.live ? (
                      <TextShimmer className="first-letter:uppercase">{state.label}</TextShimmer>
                    ) : (
                      state.label
                    )
                  }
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
              // What there is to back up, which the list under it names.
              <span className={FACTS}>
                {coverage.data
                  ? `${plural(
                      resources.filter((resource) => !resource.elsewhere).length,
                      "thing",
                    )} on this server, none backed up`
                  : "\u00a0"}
              </span>
            ) : (
              <FactLine className={FACT_LINE}>
                <Fact className="numeric">{facts.jobs}</Fact>
                <Fact className="numeric">{facts.stored}</Fact>
                {facts.next && <Fact className="numeric">{facts.next}</Fact>}
                {facts.offsite && <Fact>{facts.offsite}</Fact>}
              </FactLine>
            )
          }
          // An empty list carries New backup in its empty state; loading and
          // failed initial reads keep the header command.
          command={
            admin &&
            !empty && (
              <Button size="sm" asChild>
                <Link href="/backups/new">
                  <Plus className="size-3.5" />
                  New backup
                </Link>
              </Button>
            )
          }
          menu={<VerbMenu verbs={menu} label="Backup actions" />}
        />

        {/* Container marks fill their existing slots. Neither the marks nor
            coverage need to hold up the jobs or their retry. */}
        <Hold until={!jobs.loading || jobs.data !== undefined}>
          <LoadingRows rows={3} />
        </Hold>

        {jobs.error && <ErrorState error={jobs.error} onRetry={jobs.refresh} retryable />}
        {empty && (
          <EmptyState
            icon={Archive}
            title="Nothing is backed up yet"
            action={
              admin && (
                <span className="flex flex-wrap items-center justify-center gap-2">
                  <Button size="sm" asChild>
                    <Link href="/backups/new">
                      <Plus className="size-4" />
                      New backup
                    </Link>
                  </Button>
                  <Button size="sm" variant="outline" asChild>
                    <Link href="/backups/import">
                      <CloudDownload className="size-4" />
                      Import from a destination…
                    </Link>
                  </Button>
                </span>
              )
            }
          />
        )}

        {list.length > 0 && (
          <Panel>
            <PanelHeader
              title="Jobs"
              actions={
                <span className="flex items-center gap-3">
                  <span className="numeric text-hint text-muted-foreground">{list.length}</span>
                  <WorkspaceHelp compact />
                </span>
              }
            />
            <PanelBody flush>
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

        {coverage.error && (
          <ErrorState error={coverage.error} onRetry={coverage.refresh} retryable />
        )}
        <CoveragePanel
          report={coverage.data}
          containers={containers}
          loading={coverage.loading && !coverage.data}
          canCreate={admin && !coverage.error}
          filter={filter}
          onFilter={setFilter}
          kind={kind}
          onKind={setKind}
        />

        <BackupKeyPanel
          sectionPending={(jobs.loading && !jobs.data) || (coverage.loading && !coverage.data)}
          encrypting={list.some((job) => job.encrypt)}
          importing={list.some((job) => job.imported)}
          confirm={confirm}
        />

        <KeptPeersPanel admin={admin} confirm={confirm} />

        {dialog}
      </Page>
    </Workspace>
  )
}

/** The order the cards are read in: a failure, then a job gone quiet, then the rest by what runs next, paused last, imported after. */
function rank(job: BackupJob) {
  if (job.imported) return 4
  if (job.lastRun?.status === "failed") return 0
  if (!job.enabled && job.schedule) return 3
  return 2
}
