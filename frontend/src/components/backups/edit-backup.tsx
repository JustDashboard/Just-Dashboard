"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useParams, useRouter } from "next/navigation"
import { ApiError, get, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import type {
  BackupJob,
  BackupResource,
  BackupResourceReport,
  Container,
  DbConnection,
} from "@/lib/types"
import { forgetMemoryState, useMemoryDraft } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { Fact } from "@/components/fact-line"
import { FormNote } from "@/components/form"
import { Archive } from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { LoadingRows } from "@/components/loading"
import { Page, PageContext } from "@/components/page"
import { scheduleExpression, scheduleFields, scheduleValid } from "@/components/schedule-builder"
import { SaveBarProvider } from "@/components/settings/save-bar"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { SettingsColumn } from "@/components/settings/settings-column"
import { ErrorState, NeedsAdmin, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  draftBody,
  editDraftKey,
  nameTaken,
  startDraft,
  whatProblem,
  whenProblem,
  whereProblem,
  withPicks,
  type JobBody,
  type JobDraft,
} from "@/components/backups/job-draft"
import { JobSaveReview } from "@/components/backups/job-save-review"
import { WhatFields } from "@/components/backups/job-what"
import { WhenFields } from "@/components/backups/job-when"
import { WhereFields } from "@/components/backups/job-where"
import { destinationProduct, JobMark, jobProducts, jobProject } from "@/components/backups/marks"
import {
  contentsLabel,
  retentionLabel,
  scheduleLabel,
  targetLabel,
} from "@/components/backups/shared"

/**
 * The job as it was read when the edit began, the draft as it started from it
 * and the draft as it stands. The revision belongs to the held draft: taking
 * a newer read's revision while keeping older fields would save over a change
 * nobody here has seen.
 */
type Held = { opened: BackupJob; first: JobDraft; draft: JobDraft }

/** Whether somebody has typed into it. */
const edited = (held: Held | null) =>
  held !== null && JSON.stringify(held.draft) !== JSON.stringify(held.first)

/** The same changes drive the save bar's count and the section that owns each edit. */
function differences(a: JobBody, b: JobBody) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof JobBody>
  return [...keys].filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
}

/**
 * A backup job's settings (D8): what it takes, where it writes and when it
 * runs, one section each under one save bar, on the fields a new backup is
 * made with. It was the same dialog as a new job, opened over the job's page
 * with every control showing; a page of its own has room to say what each
 * section is now, and its address can be linked and reloaded.
 *
 * A job is saved whole, so the three sections are one form and Save is one
 * write. If somebody else saved the job since it was opened the server
 * refuses it (409 `backup_job_conflict`), and the draft, with any keys typed
 * into it, is kept while the two are compared.
 */
export function EditBackup() {
  const { job: jobId } = useParams<{ job: string }>()
  const router = useRouter()
  const { can } = useAuth()
  const admin = can("system.admin")
  const home = `/backups/${jobId}`

  const job = usePoll((signal) => get<BackupJob>(home, undefined, signal), 0, [jobId])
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
  const resources = useMemo<BackupResource[]>(() => coverage.data?.resources ?? [], [coverage.data])

  const key = editDraftKey(jobId)
  const [held, setHeld] = useMemoryDraft<Held | null>(key, null, null, edited)
  const start = (opened: BackupJob): Held => {
    const first = startDraft({
      job: opened,
      resources,
      schedule: scheduleFields(opened.schedule),
    })
    return { opened, first, draft: first }
  }
  // Started once the job and the report are both read: the report is what
  // says which of the job's paths are a volume's, a stack's, a database's.
  const ready = Boolean(job.data) && !job.loading && !coverage.loading
  // Set once the page is being left after a save or a discard: forgetting the
  // draft must not start another one from the job as it was before the save.
  const left = useRef(false)
  useEffect(() => {
    if (!ready || !job.data || left.current) return
    // A draft nobody has typed into follows the job: one left from an earlier
    // visit would otherwise save against a revision that has since moved on.
    if (held && (edited(held) || held.opened.revision === job.data.revision)) return
    setHeld(start(job.data))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `start` reads the report `ready` waits for
  }, [ready, job.data, held, setHeld])

  const [refusal, setRefusal] = useState("")
  const [conflict, setConflict] = useState(false)
  const [reviewed, setReviewed] = useState<BackupJob | null>(null)
  const [busy, setBusy] = useState(false)

  if (!admin) {
    return (
      <Page>
        <PageContext back={{ href: home, label: "Backup" }} title="Edit backup" />
        <NeedsAdmin what="A backup's settings" />
      </Page>
    )
  }
  if (job.error && !job.data) {
    return (
      <Page>
        <PageContext back={{ href: "/backups", label: "Backups" }} title="Edit backup" />
        <ErrorState error={job.error} />
      </Page>
    )
  }
  if (!held) {
    return (
      <Page>
        <PageContext back={{ href: home, label: "Backup" }} title="Edit backup" />
        <IdentityHeader loading state oneLine />
        <SettingsColumn>
          <LoadingRows rows={6} />
        </SettingsColumn>
      </Page>
    )
  }

  const { opened, draft, first } = held
  const products = jobProducts(opened, resources, docker.data ?? [])
  const project = jobProject(opened, resources)
  const manual = !opened.schedule.trim()
  const change = (patch: Partial<JobDraft>) =>
    setHeld((current) =>
      current ? { ...current, draft: { ...current.draft, ...patch } } : current,
    )
  const expression = scheduleExpression(draft.schedule)
  const body = draftBody(draft, expression, opened)
  const changes = differences(body, draftBody(first, scheduleExpression(first.schedule), opened))
  const dirty = changes.length > 0
  const sectionStatus = (...fields: (keyof JobBody)[]) => {
    const edited = fields.some((field) => changes.includes(field))
    return settingStatus({ dirty: edited, refused: edited && Boolean(refusal) })
  }
  // A conflict means the original values may differ from the server's current ones.
  const saved = conflict ? "Saved when opened" : "Saved"
  const problems = {
    what: whatProblem(draft),
    where: whereProblem(draft, opened),
    when:
      whenProblem(draft, scheduleValid(expression), opened) ??
      nameTaken(draft.name, jobs.data ?? [], opened.id),
  }
  const invalid = Boolean(problems.what || problems.where || problems.when)

  const leave = () => {
    left.current = true
    forgetMemoryState(key)
    router.push(home)
  }
  const save = async (expectedRevision = opened.revision): Promise<boolean> => {
    setRefusal("")
    try {
      await put(home, { ...body, expectedRevision })
      notify.success(`${body.name} saved`)
      leave()
      return true
    } catch (err) {
      if (err instanceof ApiError && err.code === "backup_job_conflict") {
        setConflict(true)
        setReviewed(null)
      } else {
        setRefusal(err instanceof Error ? err.message : "Could not save.")
      }
      return false
    }
  }
  const review = async () => {
    setBusy(true)
    try {
      setReviewed(await get<BackupJob>(home))
    } catch (err) {
      notify.error("Could not read the current job", err)
    } finally {
      setBusy(false)
    }
  }
  // The save bar goes to the note: it can be about any field of its section.
  const problemNote = (section: string, problem: string | null) =>
    dirty &&
    problem && (
      <FormNote tone="danger" data-fault={section} tabIndex={-1} className="rounded-sm focus-ring">
        {problem}
      </FormNote>
    )

  return (
    <Page rise>
      <PageContext back={{ href: home, label: "Backup" }} title={`Edit ${opened.name}`} />
      {/* Keep the opened job in view while the fields below describe the draft. */}
      <IdentityHeader
        label={`About ${opened.name}`}
        className="wrap-anywhere"
        oneLine
        title={opened.name}
        mark={products[0]}
        fallback={Archive}
        logo={
          project !== undefined || products.length > 1 ? (
            <JobMark products={products} project={project} size="lg" />
          ) : undefined
        }
        state={
          conflict ? (
            <Status tone="warning" label="Changed elsewhere" />
          ) : manual ? (
            <Status tone="stopped" label="Manual only" />
          ) : opened.enabled ? (
            <Status tone="notice" label="Scheduled" />
          ) : (
            <Status tone="stopped" label="Paused" />
          )
        }
        facts={
          <>
            {conflict && <Fact>{saved}</Fact>}
            {!manual && <Fact>{scheduleLabel(opened.schedule)}</Fact>}
            <Fact product={destinationProduct(opened)} mono={opened.targetKind === "local"}>
              {targetLabel(opened)}
            </Fact>
            {opened.encrypt && <Fact>Encrypted</Fact>}
          </>
        }
      />
      <SaveBarProvider>
        <SettingsColumn
          strip={
            conflict && (
              <Notice
                tone="warning"
                title={<span role="alert">This job changed while you were editing</span>}
              >
                <div className="space-y-3">
                  <p>Your draft and any keys typed into it are kept.</p>
                  <Button variant="outline" size="sm" onClick={review} disabled={busy}>
                    Compare with the saved job
                  </Button>
                  {reviewed && (
                    <>
                      <JobSaveReview current={reviewed} draft={body} />
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          onClick={() => void save(reviewed.revision)}
                          disabled={invalid || reviewed.revision <= 0}
                        >
                          Save my draft over it
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setHeld(start(reviewed))
                            setConflict(false)
                            setReviewed(null)
                          }}
                        >
                          Discard my draft
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              </Notice>
            )
          }
        >
          <SettingForm
            name="Backup"
            canEdit
            dirty={dirty}
            changes={changes.length}
            invalid={invalid}
            // While the job has changed under the draft the bar's Save would
            // only be refused again: the notice's two choices are the way on.
            held={conflict ? "changed while you were editing; choose above" : undefined}
            applies="immediately"
            error={refusal}
            onSave={() => save()}
            onDiscard={() => {
              setHeld(start(opened))
              setRefusal("")
              setConflict(false)
            }}
          >
            <SettingSection
              title="What it backs up"
              state={`${saved} · ${contentsLabel(opened)}`}
              status={sectionStatus(
                "sources",
                "excludes",
                "sqlitePaths",
                "databaseDumps",
                "pauseContainers",
              )}
            >
              <WhatFields
                compactFilters
                draft={draft}
                onPicks={(picks) =>
                  setHeld((current) =>
                    current
                      ? { ...current, draft: withPicks(current.draft, picks, resources) }
                      : current,
                  )
                }
                resources={resources}
                containers={docker.data ?? []}
                connections={connections.data ?? []}
                dockerDown={Boolean(docker.error)}
              />
              {problemNote("What it backs up", problems.what)}
            </SettingSection>
            <SettingSection
              title="Where the copies go"
              state={
                <span className="wrap-anywhere">
                  {saved} ·{" "}
                  <span className={opened.targetKind === "local" ? "font-id" : undefined}>
                    {targetLabel(opened, { includePrefix: true })}
                  </span>
                </span>
              }
              status={sectionStatus(
                "targetKind",
                "target",
                "destinationFrom",
                "forgetHostKey",
                "secrets",
                "encrypt",
              )}
            >
              <WhereFields
                draft={draft}
                onChange={change}
                opened={opened}
                jobs={(jobs.data ?? []).filter((other) => other.id !== opened.id)}
              />
              {problemNote("Where the copies go", problems.where)}
            </SettingSection>
            <SettingSection
              title="When it runs"
              state={`${saved} · ${scheduleLabel(opened.schedule)} · ${retentionLabel(opened)}`}
              status={sectionStatus(
                "schedule",
                "retention",
                "retentionDays",
                "enabled",
                "name",
                "recovery",
                "expectedRecoveryOutput",
              )}
            >
              <WhenFields
                draft={draft}
                onChange={change}
                opened={opened}
                timeZone={coverage.data?.timeZone}
              />
              {problemNote("When it runs", problems.when)}
            </SettingSection>
          </SettingForm>
        </SettingsColumn>
      </SaveBarProvider>
    </Page>
  )
}
