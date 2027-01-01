"use client"

import { useEffect, useMemo, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { ApiError, get, post } from "@/lib/api"
import { useShortTouch } from "@/lib/breakpoints"
import { revealDelta } from "@/lib/scroll-reveal"
import { describeCron } from "@/lib/cron"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type {
  BackupJob,
  BackupResource,
  BackupResourceReport,
  Container,
  DbConnection,
} from "@/lib/types"
import {
  forgetMemoryState,
  forgetSessionState,
  useMemoryDraft,
  useSessionState,
} from "@/lib/view-state"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import {
  FlowActions,
  FlowHeader,
  FlowPanel,
  FlowPanelBody,
  FlowSteps,
  StickyFlowFooter,
} from "@/components/flow"
import { Page } from "@/components/page"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { scheduleExpression, scheduleFields, scheduleValid } from "@/components/schedule-builder"
import { ErrorState, NeedsAdmin } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { BackupQuestion } from "@/components/backups/backup-question"
import { encrypts } from "@/components/backups/encryption"
import {
  draftBody,
  joinDraft,
  lostKeys,
  nameTaken,
  NO_SECRETS,
  placeLabel,
  readHeldDraft,
  resourceForFolder,
  resourceKey,
  splitDraft,
  startDraft,
  typedAfter,
  whatProblem,
  whenProblem,
  whereProblem,
  withPicks,
  type DraftSecrets,
  type HeldDraft,
  type JobDraft,
  type JobPrefill,
} from "@/components/backups/job-draft"
import { backupChoiceLayout, WhatFields } from "@/components/backups/job-what"
import { WhenFields } from "@/components/backups/job-when"
import { WhereFields } from "@/components/backups/job-where"
import { pickedInputs, selectedSources } from "@/components/backups/resource-picks"
import { retentionLabel } from "@/components/backups/shared"
import { MonoValue } from "@/components/wire/mono-value"

const STEPS = [
  { key: "what", label: "What" },
  { key: "where", label: "Where" },
  { key: "when", label: "When" },
] as const

type Step = (typeof STEPS)[number]["key"]

const QUESTIONS: Record<Step, string> = {
  what: "What do you want to back up?",
  where: "Where should the copies go?",
  when: "When should it run?",
}

/**
 * The draft kept for the tab, and what it was opened for. Its keys are kept
 * apart, under `KEYS`, in memory only.
 */
const DRAFT = "backups.job.new"
const KEYS = `${DRAFT}.keys`

/**
 * A new backup, as three questions: what, where, when (§17).
 *
 * It was one dialog of five sections and some thirty controls, all on screen
 * at once: two boxes of paths and globs, a select of destinations over a
 * dozen fields, a schedule, then SQLite files, every saved connection and
 * every container on the server as checkboxes, and an application recovery
 * check. The operator's words for it were "intimidating" and "confusing", and
 * a person who has never made a backup had no way to tell which of it they
 * had to answer. They have to answer three things, so those are the three
 * screens, each with a default that works: pick a thing the server has, keep
 * the folder on this server, run every night and keep seven.
 *
 * The answers are held for the tab (`useSessionState`), so a look at the
 * volume a backup should cover, or a reload of the step, does not mean
 * starting again; Start over and Create let them go. A destination's keys and
 * the recovery check's canary are the exception (`SECRET_FIELDS`): they are
 * held in the page's memory only, never written to Web Storage. The tab keeps
 * only which of them were typed, so a reload asks for those again on their
 * step (`lostKeys`) rather than letting Create save without them, and a draft
 * an older page wrote starts again (`readHeldDraft`). A link that names a
 * thing (`?resource=`, `?database=`, `?source=`) starts from that thing rather
 * than from what was left, and a folder that is exactly one thing's arrives
 * as that thing picked.
 */
export function NewBackup() {
  const { can } = useAuth()
  const router = useRouter()
  const search = useSearchParams()
  const admin = can("system.admin")
  const short = useShortTouch()

  const coverage = usePoll(
    (signal) => get<BackupResourceReport>("/backups/resources", undefined, signal),
    0,
    [],
  )
  const jobs = usePoll((signal) => get<BackupJob[]>("/backups/", undefined, signal), 0, [])
  const docker = usePoll(
    (signal) => get<Container[]>("/docker/containers/", undefined, signal),
    0,
    [],
  )
  const connections = usePoll(
    (signal) => get<DbConnection[]>("/databases/", undefined, signal),
    0,
    [],
  )
  // A report that could not be read leaves folders to type: the form still
  // works, it only has nothing to offer.
  const resources = useMemo(() => coverage.data?.resources ?? [], [coverage.data])
  const settled = !coverage.loading

  const resource = search.get("resource")
  const database = search.get("database")
  const source = search.get("source")
  const from = resource
    ? `resource:${resource}`
    : database
      ? `database:${database}`
      : source
        ? `source:${source}`
        : ""

  const [stored, setHeld] = useSessionState<HeldDraft | null>(DRAFT, null)
  const [keys, setKeys] = useMemoryDraft<DraftSecrets>(KEYS, NO_SECRETS)
  // What the tab kept, as long as it is a draft this page can read.
  const blank = useMemo(
    () => splitDraft(startDraft({ resources: [], schedule: scheduleFields("0 3 * * *") })).kept,
    [],
  )
  const held = useMemo(() => readHeldDraft(stored, blank), [stored, blank])
  // What the link asked for, once the report can say what it is.
  const prefill = useMemo<JobPrefill | undefined>(() => {
    if (resource) return { resourceKey: resource }
    if (source) {
      const thing = resourceForFolder(resources, source)
      return thing ? { resourceKey: resourceKey(thing) } : { source }
    }
    if (database) {
      const named = resources.find(
        (item) => item.kind === "database" && String(item.connectionId) === database,
      )
      return named ? { resourceKey: resourceKey(named) } : undefined
    }
    return undefined
  }, [resource, source, database, resources])
  useEffect(() => {
    if (!settled || held?.from === from) return
    // Another arrival is another backup: what was typed for the last one,
    // keys included, is not carried over to a different pick.
    const started = splitDraft(
      startDraft({ prefill, resources, schedule: scheduleFields("0 3 * * *") }),
    )
    setHeld({ from, draft: started.kept, typed: typedAfter([], started.secrets) })
    setKeys({ ...NO_SECRETS, ...started.secrets })
  }, [settled, held, from, prefill, resources, setHeld, setKeys])
  const draft = held?.from === from ? joinDraft(held.draft, keys) : null
  const change = (patch: Partial<JobDraft>) => {
    const { kept, secrets } = splitDraft(patch)
    setHeld((current) => {
      const now = readHeldDraft(current, blank)
      return now
        ? { ...now, draft: { ...now.draft, ...kept }, typed: typedAfter(now.typed, secrets) }
        : current
    })
    if (Object.keys(secrets).length > 0) setKeys((current) => ({ ...current, ...secrets }))
  }
  const forget = () => {
    forgetSessionState(DRAFT)
    forgetMemoryState(DRAFT)
  }

  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState("")

  if (!admin) {
    return (
      <Page register="flow">
        <FlowHeader back={BACK} question="New backup" />
        <NeedsAdmin what="A new backup" />
      </Page>
    )
  }

  const expression = draft ? scheduleExpression(draft.schedule) : ""
  // Keys a reload let go of are asked for again, not saved as blank.
  const lost = draft ? lostKeys(draft, held?.typed) : null
  const problems: Record<Step, string | null> = draft
    ? {
        what: whatProblem(draft),
        where: lost?.where ?? whereProblem(draft, undefined),
        when:
          whenProblem(draft, scheduleValid(expression)) ??
          lost?.when ??
          nameTaken(draft.name, jobs.data ?? []),
      }
    : { what: null, where: null, when: null }
  // The step the address names, held back to the first one not answered: a
  // link to the last screen of an empty draft opens the first.
  const asked = STEPS.findIndex((item) => item.key === search.get("step"))
  const reachable = problems.what ? 0 : problems.where ? 1 : 2
  const at = Math.min(Math.max(asked, 0), reachable)
  const step = STEPS[at].key
  const go = (index: number) => {
    const params = new URLSearchParams(search.toString())
    params.set("step", STEPS[index].key)
    setRefusal("")
    router.push(`/backups/new?${params.toString()}`)
  }
  const startOver = () => {
    forget()
    setRefusal("")
    router.replace("/backups/new")
  }

  const create = async () => {
    if (!draft || busy) return
    setBusy(true)
    setRefusal("")
    try {
      const job = await post<BackupJob>("/backups/", draftBody(draft, expression))
      let started = false
      if (draft.runNow) {
        try {
          await post(`/backups/${job.id}/run`)
          started = true
        } catch (err) {
          notify.error("The backup was made, and its first run did not start", err)
        }
      }
      forget()
      notify.success(started ? `${job.name} made, and taking its first backup` : `${job.name} made`)
      router.push(`/backups/${job.id}`)
    } catch (err) {
      setRefusal(err instanceof ApiError || err instanceof Error ? err.message : "Could not save.")
      setBusy(false)
    }
  }

  const problem = problems[step]
  const last = at === STEPS.length - 1
  const count = draft ? selectedSources(draft.picks) : 0
  const touched = count > 0 || draft?.named

  return (
    <Page register="flow" fill="xl" rise className="@container/backup-page xl:overflow-visible">
      <FlowHeader
        className={
          short
            ? "@lg/backup-page:grid @lg/backup-page:grid-cols-[1.4fr_1fr] @lg/backup-page:items-end"
            : undefined
        }
        back={BACK}
        question={<BackupQuestion>{QUESTIONS[step]}</BackupQuestion>}
        steps={<FlowSteps steps={[...STEPS]} current={at} />}
        actions={
          touched && (
            // Its word on the page's edge on a phone, on whichever line it lands.
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground max-sm:-mx-3"
              onClick={startOver}
            >
              Start over
            </Button>
          )
        }
      />
      {coverage.error && settled && (
        <ErrorState error={coverage.error} onRetry={coverage.refresh} retryable />
      )}
      {!draft ? (
        <Skeleton className="h-96 rounded-group" />
      ) : (
        // At large type the summary alone can fill the page beside the sidebar.
        // Keep the whole draft in the page scroll until both columns fit.
        <div
          className={cn(
            "grid min-h-0 min-w-0 shrink-0 grid-cols-1 gap-x-6 gap-y-8 xl:@max-4xl/backup-page:pb-8",
            "xl:@4xl/backup-page:flex-1 xl:@4xl/backup-page:grid-cols-[minmax(0,1fr)_22rem] xl:@4xl/backup-page:grid-rows-fill xl:@4xl/backup-page:items-start",
          )}
        >
          <FlowPanel className="@container/backup xl:max-h-full xl:min-h-0">
            <FlowPanelBody
              key={step}
              ref={keepFieldInView}
              className={cn(
                "xl:min-h-0 xl:overflow-y-auto",
                short && "py-2",
                backupChoiceLayout,
                "@max-3xs/backup:[&_label:has([role=switch])]:flex-wrap @max-3xs/backup:[&_label:has([role=switch])]:gap-2",
              )}
            >
              {step === "what" ? (
                <WhatFields
                  compactFilters={short}
                  draft={draft}
                  onPicks={(picks) =>
                    setHeld((current) => {
                      const now = readHeldDraft(current, blank)
                      return now
                        ? {
                            ...now,
                            draft: splitDraft(
                              withPicks(joinDraft(now.draft, NO_SECRETS), picks, resources),
                            ).kept,
                          }
                        : current
                    })
                  }
                  resources={resources}
                  containers={docker.data ?? []}
                  connections={connections.data ?? []}
                  dockerDown={Boolean(docker.error)}
                />
              ) : step === "where" ? (
                <WhereFields draft={draft} onChange={change} jobs={jobs.data ?? []} />
              ) : (
                <WhenFields
                  draft={draft}
                  onChange={change}
                  create
                  timeZone={coverage.data?.timeZone}
                />
              )}
            </FlowPanelBody>
            <StickyFlowFooter>
              <FlowActions
                className={cn(
                  "max-sm:[&>div]:w-full max-sm:[&>div]:justify-between",
                  short && "gap-y-1 py-1.5",
                )}
                note={
                  refusal ? (
                    <span role="alert" className="text-destructive">
                      {refusal}
                    </span>
                  ) : (
                    problem
                  )
                }
                secondary={
                  at > 0 ? (
                    <Button
                      variant="ghost"
                      className="text-muted-foreground"
                      disabled={busy}
                      onClick={() => go(at - 1)}
                    >
                      Back
                    </Button>
                  ) : (
                    <span
                      role="status"
                      className="numeric text-xs text-muted-foreground xl:@4xl/backup-page:hidden"
                    >
                      {plural(count, "source")} selected
                    </span>
                  )
                }
              >
                {last ? (
                  <Button
                    className="h-auto min-h-(--control-h) max-w-full wrap-anywhere whitespace-normal"
                    pending={busy}
                    disabled={Boolean(problem)}
                    onClick={() => void create()}
                  >
                    Create backup
                  </Button>
                ) : (
                  <Button disabled={Boolean(problem)} onClick={() => go(at + 1)}>
                    Continue
                  </Button>
                )}
              </FlowActions>
            </StickyFlowFooter>
          </FlowPanel>
          <DraftSummary
            draft={draft}
            at={at}
            expression={expression}
            resources={resources}
            jobs={jobs.data ?? []}
          />
        </div>
      )}
    </Page>
  )
}

// A phone keyboard can pan or resize the visual viewport alone. Recheck
// the focused field after it opens, leaving a pinch zoom and a tall editor alone.
function keepFieldInView(body: HTMLDivElement | null) {
  const shell = body?.closest<HTMLElement>("[data-workspace-shell-scroll]")
  const viewport = window.visualViewport
  if (!body || !shell || !viewport) return
  let frame = 0
  const show = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const active = document.activeElement
      if (!body.contains(active) || !active?.matches("input, textarea") || viewport.scale !== 1)
        return
      const page = shell.getBoundingClientRect()
      const footer = body.nextElementSibling?.getBoundingClientRect()
      const top = Math.max(page.top, viewport.offsetTop)
      const bottom = Math.min(
        page.bottom,
        footer?.top ?? Infinity,
        viewport.offsetTop + viewport.height,
      )
      const box = active.getBoundingClientRect()
      if (box.height > bottom - top) return
      const label = (active as HTMLInputElement).labels?.[0]?.getBoundingClientRect()
      const region =
        label && box.bottom - label.top + 24 <= bottom - top
          ? { top: label.top, bottom: box.bottom }
          : box
      const scroll = body.scrollHeight > body.clientHeight ? body : shell
      scroll.scrollTop += revealDelta(
        region,
        { top, bottom },
        {
          up: scroll.scrollTop,
          down: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
        },
      )
    })
  }
  body.addEventListener("focusin", show)
  viewport.addEventListener("resize", show)
  viewport.addEventListener("scroll", show)
  return () => {
    cancelAnimationFrame(frame)
    body.removeEventListener("focusin", show)
    viewport.removeEventListener("resize", show)
    viewport.removeEventListener("scroll", show)
  }
}

const BACK = { href: "/backups", label: "Backups" }

/**
 * What the answers add up to so far, in the words the job's own page will
 * use: what it takes and what that brings with it, where it goes, when it
 * runs. A step not reached yet says nothing rather than a default nobody
 * chose.
 */
function DraftSummary({
  draft,
  at,
  expression,
  resources,
  jobs,
}: {
  draft: JobDraft
  at: number
  expression: string
  resources: BackupResource[]
  jobs: BackupJob[]
}) {
  const inputs = pickedInputs(draft.picks)
  const things = Object.keys(draft.picks.picks).map(
    (picked) => resources.find((item) => resourceKey(item) === picked)?.name ?? picked,
  )
  const dumps = inputs.databaseDumps.length
  const sameAs = jobs.find((job) => job.id === draft.destinationFrom)?.name
  const brings = [
    dumps > 0 &&
      // "Dumped", and not by what: Postgres and MySQL by their own tools, Redis
      // by the dashboard's reader, and the line is true of all of them.
      `${dumps === 1 ? "The database is" : `${dumps} databases are`} dumped, not copied as files.`,
    inputs.sqlitePaths.length > 0 &&
      `${inputs.sqlitePaths.length === 1 ? "A SQLite file is" : `${inputs.sqlitePaths.length} SQLite files are`} copied as one consistent moment.`,
    inputs.pauseContainers.length > 0 &&
      `${inputs.pauseContainers.join(", ")} ${inputs.pauseContainers.length === 1 ? "is" : "are"} paused while the archive is written.`,
  ].filter(Boolean) as string[]
  return (
    <Panel aria-label="This backup" className="xl:max-h-full xl:overflow-y-auto">
      <PanelHeader title="This backup" />
      <PanelBody flush>
        <dl className="flex min-w-0 flex-col gap-4 text-body">
          <SummaryPart term="Takes">
            {things.length === 0 && draft.picks.manual.sources.length === 0 ? (
              <span className="text-muted-foreground">Nothing picked yet</span>
            ) : (
              <ul className="flex min-w-0 flex-col gap-0.5">
                {things.map((name) => (
                  <li key={`thing:${name}`} className="wrap-anywhere">
                    {name}
                  </li>
                ))}
                {draft.picks.manual.sources.map((path) => (
                  <li key={`path:${path}`} className="font-id wrap-anywhere">
                    <MonoValue value={path} />
                  </li>
                ))}
              </ul>
            )}
            {brings.map((line) => (
              <p key={line} className="text-hint text-muted-foreground">
                {line}
              </p>
            ))}
          </SummaryPart>
          {at >= 1 && (
            <SummaryPart term="Goes to">
              {whereProblem(draft, undefined) ? (
                <span className="text-muted-foreground">Not set yet</span>
              ) : (
                <span className="wrap-anywhere">{placeLabel(draft, sameAs)}</span>
              )}
              <p className="text-hint text-muted-foreground">
                {encrypts(draft.encrypt, draft.targetKind) ? "Encrypted" : "Not encrypted"}
              </p>
            </SummaryPart>
          )}
          {at >= 2 && (
            <SummaryPart term="Runs">
              {expression === ""
                ? "Only when you run it"
                : scheduleValid(expression)
                  ? describeCron(expression)
                  : "Not set yet"}
              <p className="text-hint text-muted-foreground">
                {retentionLabel({
                  retention: Number(draft.retention) || 0,
                  retentionDays: Number(draft.retentionDays) || 0,
                })}
              </p>
            </SummaryPart>
          )}
        </dl>
      </PanelBody>
    </Panel>
  )
}

function SummaryPart({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="eyebrow">{term}</dt>
      <dd className="flex min-w-0 flex-col gap-1">{children}</dd>
    </div>
  )
}
