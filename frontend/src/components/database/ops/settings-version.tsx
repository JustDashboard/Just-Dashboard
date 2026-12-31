"use client"

import { useCallback, useEffect, useState } from "react"
import { TextLink } from "@/components/inline-link"
import {
  Archive,
  ArrowCircleUp,
  ArrowLeftRight,
  Check,
  CheckCircle,
  Copy,
  CrossCircle,
  RotateCounterClockwise,
  Warning,
  type Icon,
} from "@/components/icons"
import { ApiError, errorMessage, post } from "@/lib/api"
import { bytes } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { Job } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { SettingSection } from "@/components/settings/setting-card"
import { Detail, DetailList } from "@/components/detail-list"
import { SETTING_FACTS } from "@/components/database/ops/fact-columns"
import { Segments } from "@/components/segments"
import { FormFact, FormNote, OptionList, OptionRow } from "@/components/form"
import { ErrorState, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { read } from "@/components/database/home/read"
import { EngineMark } from "@/components/database/kit"
import { transferPrefix } from "@/components/database/ops/backups-model"
import {
  TransferProgress,
  useTransferJob,
  type WatchedJob,
} from "@/components/database/ops/backups-job"
import { TaskDialog } from "@/components/database/ops/settings-dialog"
import {
  blockers,
  endedWords,
  isUpgradeReading,
  keptProblem,
  keptWords,
  lastWords,
  reportOf,
  reportWords,
  stepStates,
  upgradeJobKind,
  upgradeSteps,
  type UpgradeStepState,
  type DbUpgrade,
  type DbUpgradeCheck,
  type DbUpgradeRecord,
  type DbUpgradeReport,
} from "@/components/database/ops/settings-version-model"
import { useDatabase } from "@/components/database/shell/database-context"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * The server's release, and moving it to a newer one.
 *
 * A server Databases started runs one release of a closed list of images, and
 * a newer release of the same image is in that list too. The page reads which
 * release this is and which it can be moved to, checks one — the release is
 * started beside the server and asked what it carries, and nothing on the
 * server changes — and, once nothing stops it, upgrades: a new server beside
 * the old one with everything copied in, put in the old one's place under its
 * name, port and password. The old one is then kept, stopped, with its data,
 * until the reader finishes the upgrade, which removes it, or reverts it,
 * which puts it back.
 *
 * Each of the three is a job on the server, like a dump or a restore of this
 * connection and one at a time with them: the page begins one and follows it
 * by its id, and one found running is shown on arrival.
 *
 * What an upgrade does is said under the releases: the four steps between the
 * release that runs and the one it becomes, each in a few words, and while one
 * runs the step it is at is marked. The full sentences are the confirmation's,
 * which is where they are acted on.
 */
export function VersionSections({ confirm }: { confirm: (request: ConfirmRequest) => void }) {
  const { id, conn, engine, status, readOnly } = useDatabase()
  const { can } = useAuth()
  const upgrade = usePoll(
    (signal) => read<DbUpgrade>(`/databases/${id}/upgrade`, isUpgradeReading, undefined, signal),
    0,
    [id],
  )
  const view = upgrade.data
  const [began, setBegan] = useState<string>()
  const [dismissed, setDismissed] = useState<string[]>([])
  const [reports, setReports] = useState<Record<string, DbUpgradeReport>>({})
  const [requestingCheck, setRequestingCheck] = useState(false)
  const [chosen, setChosen] = useState<string>()
  const [reverting, setReverting] = useState(false)

  const running = view?.job
  const watchedId = began || (running && !dismissed.includes(running.id) ? running.id : "") || ""
  const live = Boolean(began) || running?.id === watchedId
  const refreshUpgrade = upgrade.refresh
  const refreshStatus = status.refresh
  const name = conn.name
  const onEnd = useCallback(
    ({ job, lines }: WatchedJob) => {
      refreshUpgrade()
      refreshStatus()
      const kind = upgradeJobKind(job)
      const said = endedWords(kind, job, name)
      if (kind === "check" && job.status === "succeeded") {
        const report = reportOf(lines)
        if (report) {
          setReports((held) => ({ ...held, [report.to]: report }))
          // The report below says what the console did, line by line.
          setDismissed((held) => [...held, job.id])
          setBegan(undefined)
          return
        }
      }
      if (said.tone === "success") notify.success(said.title)
      else if (said.tone === "error") notify.error(said.title, said.description)
      else notify.info(said.title)
    },
    [refreshUpgrade, refreshStatus, name],
  )
  const transfer = useTransferJob(watchedId, transferPrefix(id), live, onEnd)
  const readingJob = Boolean(watchedId) && !transfer.current && !transfer.missing
  const busy = requestingCheck || readingJob || transfer.current?.job.status === "running"
  // A check moves nothing; an upgrade and a revert carry the server across.
  const runningKind = busy && transfer.current ? upgradeJobKind(transfer.current.job) : undefined
  // The step an upgrade is at is the record's to say, and it moves while the job runs.
  useEffect(() => {
    if (runningKind !== "upgrade") return
    const timer = window.setInterval(refreshUpgrade, 3000)
    return () => window.clearInterval(timer)
  }, [runningKind, refreshUpgrade])

  const begin = async (path: string, body: object) => {
    try {
      const job = await post<Job>(`/databases/${id}/upgrade${path}`, body)
      setBegan(job.id)
      refreshUpgrade()
    } catch (err) {
      // Another dump, restore or upgrade of this connection is running: it
      // is the one to watch.
      if (err instanceof ApiError && err.code === "transfer_running" && err.resource) {
        setBegan(err.resource)
        return
      }
      throw err
    }
  }
  const dismiss = () => {
    if (watchedId) setDismissed((held) => [...held, watchedId])
    setBegan(undefined)
  }

  const label = view?.label ?? engine.label
  const kept = view?.window?.state === "upgraded" ? view.window : undefined
  const targets = view?.targets ?? []
  const to = chosen && targets.some((t) => t.version === chosen) ? chosen : targets[0]?.version
  const checking = requestingCheck || runningKind === "check"
  const report = to && !checking ? reports[to] : undefined
  const mayChange = can("destructive") && !readOnly

  const progress = transfer.current && (
    <TransferProgress
      watched={transfer.current}
      canStop={can("system.admin")}
      onStop={() => void transfer.stop()}
      onDismiss={dismiss}
    />
  )

  const upgradeNow = () => {
    if (!view || !to || !report?.ready || blockers(report).length > 0 || busy || !mayChange) return
    const steps = upgradeSteps(
      {
        label,
        from: report.server,
        to,
        name,
        database: conn.database || name,
      },
      report,
    )
    confirm({
      title: `Upgrade to ${label} ${to}`,
      confirmLabel: "Upgrade",
      tone: "command",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name,
        facts: (
          <>
            <FormFact label="From">{report.server}</FormFact>
            <FormFact label="To">{report.target}</FormFact>
            {view.container && (
              <FormFact label="Container" mono>
                {view.container}
              </FormFact>
            )}
          </>
        ),
      },
      description: (
        <>
          {steps.map((step) => (
            <p key={step}>{step}</p>
          ))}
        </>
      ),
      action: async () => {
        await begin("", { version: to })
        return "reported"
      },
    })
  }

  const finish = (record: DbUpgradeRecord) =>
    confirm({
      title: "Finish the upgrade",
      confirmLabel: `Remove ${label} ${record.fromVersion}`,
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: <span className="font-id">{record.previous}</span>,
        facts: (
          <>
            <FormFact label="Release">
              {label} {record.fromVersion}
            </FormFact>
            {record.previousVolume && (
              <FormFact label="Data volume" mono>
                {record.previousVolume}
              </FormFact>
            )}
          </>
        ),
      },
      description: (
        <>
          <p>
            Removes <span className="font-id">{record.previous}</span> and its data volume
            {record.previousVolume ? (
              <>
                {" "}
                <span className="font-id">{record.previousVolume}</span>
              </>
            ) : null}
            . {label} {record.toVersion} keeps running as {record.container}, and nothing that
            connects to it changes.
          </p>
          <p>
            After this the upgrade cannot be reverted.
            {record.safetyDump
              ? ` The safety dump ${record.safetyDump} taken before it is kept with the other dumps.`
              : ""}
          </p>
        </>
      ),
      action: async () => {
        const done = await post<{ detail: string; warnings?: string[] }>(
          `/databases/${id}/upgrade/complete`,
          {},
        )
        for (const warning of done.warnings ?? []) notify.warning("Kept", { description: warning })
        notify.success(`${name} stays on ${label} ${record.toVersion}`, {
          description: done.detail,
        })
        refreshUpgrade()
        return "reported"
      },
    })

  return (
    <>
      <VersionSection
        upgrade={view}
        error={upgrade.error}
        onRetry={refreshUpgrade}
        to={kept ? undefined : to}
        upgrading={runningKind === "upgrade"}
        report={report}
      />
      {view && kept ? (
        <KeptSection
          record={kept}
          label={label}
          progress={progress}
          busy={busy}
          mayChange={mayChange}
          protectedNote={readOnly}
          onFinish={() => finish(kept)}
          onRevert={() => setReverting(true)}
        />
      ) : view && (targets.length > 0 || progress) ? (
        <UpgradeSection
          upgrade={view}
          label={label}
          to={to}
          onTo={setChosen}
          report={report}
          progress={progress}
          busy={busy}
          mayChange={mayChange}
          protectedNote={readOnly}
          checking={checking}
          readingJob={readingJob}
          onCheck={() => {
            if (!to || busy) return
            // Once another check starts, the previous report no longer
            // authorizes an upgrade, even if the new check fails.
            setReports((held) => {
              const next = { ...held }
              delete next[to]
              return next
            })
            setRequestingCheck(true)
            void begin("/check", { version: to })
              .catch((err) => notify.error(`Could not check ${label} ${to}`, err))
              .finally(() => setRequestingCheck(false))
          }}
          onUpgrade={upgradeNow}
        />
      ) : null}
      {reverting && kept && (
        <RevertDialog
          record={kept}
          label={label}
          onStart={(dumpFirst) => begin("/revert", { dumpFirst })}
          onClose={() => setReverting(false)}
        />
      )}
    </>
  )
}

/**
 * What the server runs, as facts: the release it runs, with the image it was
 * started from, its container and the volume that holds its data, and the way
 * to the newer release under it. Where it is not a server this page can move, why.
 */
function VersionSection({
  upgrade,
  error,
  onRetry,
  to,
  upgrading,
  report,
}: {
  upgrade: DbUpgrade | undefined
  error: Error | undefined
  onRetry: () => void
  /** The release a check or an upgrade is about. */
  to: string | undefined
  /** An upgrade is running: the step it is at is marked. */
  upgrading: boolean
  /** What the last check of `to` found, for the size of the copy. */
  report: DbUpgradeReport | undefined
}) {
  const { engine, summary } = useDatabase()
  // The database may still answer when Docker cannot read its upgrade options.
  const fallback = !upgrade && error ? summary?.versionNumber : undefined
  return (
    <SettingSection
      id="version"
      title="Version"
      state={fallback ? `${engine.label} ${fallback}` : undefined}
    >
      {!upgrade ? (
        error ? (
          <ErrorState
            what={fallback ? "upgrade options" : "which release it runs"}
            error={error}
            onRetry={onRetry}
          />
        ) : (
          // The facts' first rows, so the read landing moves little under them.
          <div className="space-y-2.5" aria-hidden>
            <Skeleton className="h-3 w-64 max-w-full" />
            <Skeleton className="h-3 w-48 max-w-full" />
          </div>
        )
      ) : (
        <div className="animate-rise space-y-4">
          <VersionFacts upgrade={upgrade} to={to} upgrading={upgrading} report={report} />
          {!upgrade.window && upgrade.targets.length === 0 && upgrade.reason && (
            <FormNote data-slot="upgrade-reason">{upgrade.reason}</FormNote>
          )}
        </div>
      )}
    </SettingSection>
  )
}

/** A container by name, as the way to its page. */
function ContainerLink({ name }: { name: string }) {
  return (
    <TextLink
      href={`/docker/containers/${encodeURIComponent(name)}`}
      className="inline-block max-w-full align-bottom font-id wrap-anywhere"
    >
      <MonoValue value={name} />
    </TextLink>
  )
}

/** A fact's literal after its word: "image postgres:16-alpine". */
function Named({ word, children }: { word: string; children: React.ReactNode }) {
  return (
    <span>
      {" · "}
      {word} <span className="font-id wrap-anywhere">{children}</span>
    </span>
  )
}

/** The four things an upgrade does, in the order it does them. */
const STEPS: { key: string; icon: Icon; title: string }[] = [
  { key: "dump", icon: Archive, title: "Dump" },
  { key: "start", icon: ArrowCircleUp, title: "New server" },
  { key: "copy", icon: Copy, title: "Copy" },
  { key: "switch", icon: ArrowLeftRight, title: "Switch" },
]

/**
 * The server and the release it would become, as facts: the release it runs
 * with its container, image and data volume; the newer release and its
 * image; and the four steps an upgrade takes, each ticked once it is behind
 * and marked while it is being taken.
 *
 * After an upgrade the kept server is said first: still there, stopped, and
 * no longer what answers. A server with no newer release and no kept one is
 * its one row, since there is nowhere for it to go.
 */
function VersionFacts({
  upgrade,
  to,
  upgrading,
  report,
}: {
  upgrade: DbUpgrade
  to: string | undefined
  upgrading: boolean
  report: DbUpgradeReport | undefined
}) {
  const { engine, summary } = useDatabase()
  const kept = upgrade.window?.state === "upgraded" ? upgrade.window : undefined
  const label = upgrade.label ?? engine.label
  const target = kept ? undefined : upgrade.targets.find((one) => one.version === to)
  if (!upgrade.container && !upgrade.image && !summary?.versionNumber && !upgrade.version)
    return null
  const now = `${label} ${summary?.versionNumber ?? upgrade.version ?? ""}`.trim()
  const volume = kept ? (kept.volume ?? upgrade.volume) : upgrade.volume
  const gone = kept?.previousState === "missing"
  const states = stepStates(upgrading ? upgrade.window?.phase : undefined, upgrading)
  const hints = target && [
    "kept with its dumps",
    `${label} ${target.version} starts beside it`,
    report ? `${bytes(report.bytes)}, reads only meanwhile` : "reads only meanwhile",
    "takes its name, port and password",
  ]

  return (
    <div data-slot="version-facts" className="space-y-4">
      <DetailList stackOnNarrow aria-label="The server and its releases" className={SETTING_FACTS}>
        {kept && (
          <Detail label="Kept, stopped">
            <span data-slot="kept-server">
              {label} {kept.fromVersion}
              {kept.previous && (
                <span>
                  {" · "}
                  {gone ? (
                    <MonoValue value={kept.previous} />
                  ) : (
                    <ContainerLink name={kept.previous} />
                  )}
                  {kept.previousState && !gone ? ` · ${kept.previousState}` : ""}
                </span>
              )}
              {kept.previousVolume && <Named word="data">{kept.previousVolume}</Named>}
            </span>
          </Detail>
        )}
        <Detail label="Runs now">
          {now}
          {upgrade.container && (
            <span>
              {" · "}
              <ContainerLink name={upgrade.container} />
            </span>
          )}
          {upgrade.image && <Named word="image">{upgrade.image}</Named>}
          {volume && <Named word="data">{volume}</Named>}
        </Detail>
        {target && (
          <Detail label={upgrading ? "Being copied into" : "Newer release"}>
            {label} {target.version}
            <Named word="image">{target.image}</Named>
          </Detail>
        )}
      </DetailList>
      {hints && (
        <ol aria-label="What an upgrade does" className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {STEPS.map((step, index) => (
            <UpgradeStep key={step.key} step={step} state={states[index]} hint={hints[index]} />
          ))}
        </ol>
      )}
    </div>
  )
}

/** One step of an upgrade: its glyph, ticked once it is behind, its name and what it does. */
function UpgradeStep({
  step,
  state,
  hint,
}: {
  step: (typeof STEPS)[number]
  state: UpgradeStepState
  hint: string
}) {
  const Glyph = state === "done" ? Check : step.icon
  return (
    <li
      data-step={step.key}
      data-state={state}
      className="flex min-w-0 items-baseline gap-2 text-xs leading-snug"
    >
      <Glyph
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 self-center",
          state === "done"
            ? "text-success"
            : state === "running"
              ? "text-brand"
              : "text-muted-foreground",
        )}
      />
      <span className="min-w-0">
        <span className="font-medium">
          {step.title}
          <span className="sr-only">
            {state === "done" ? ", done" : state === "running" ? ", running" : ""}
          </span>
        </span>
        <span className="text-muted-foreground"> {hint}</span>
      </span>
    </li>
  )
}

/**
 * Moving the server to a newer release: which one, what the checks found,
 * and the command once nothing stops it. The reader runs the checks first;
 * the upgrade repeats them on the server before it changes anything.
 */
function UpgradeSection({
  upgrade,
  label,
  to,
  onTo,
  report,
  progress,
  busy,
  mayChange,
  protectedNote,
  checking,
  readingJob,
  onCheck,
  onUpgrade,
}: {
  upgrade: DbUpgrade
  label: string
  to: string | undefined
  onTo: (version: string) => void
  report: DbUpgradeReport | undefined
  progress: React.ReactNode
  busy: boolean
  mayChange: boolean
  protectedNote: boolean
  checking: boolean
  readingJob: boolean
  onCheck: () => void
  onUpgrade: () => void
}) {
  const last = lastWords(upgrade.last, label)
  const stopping = report ? blockers(report) : []
  return (
    <SettingSection
      id="upgrade"
      title="Upgrade to a newer release"
      state={
        checking
          ? "Checking readiness…"
          : readingJob
            ? "Reading progress…"
            : to
              ? reportWords(report)
              : undefined
      }
      actions={
        to && (
          <>
            <Button
              size="sm"
              variant="outline"
              className="h-auto min-h-(--control-h) max-w-full py-1 text-balance wrap-anywhere whitespace-normal"
              disabled={busy || !upgrade.offered}
              pending={checking}
              onClick={onCheck}
            >
              <Check />
              {report ? "Check again" : `Check ${label} ${to}`}
            </Button>
            {mayChange && report?.ready && stopping.length === 0 && (
              <Button
                size="sm"
                variant="outline"
                className="h-auto min-h-(--control-h) max-w-full py-1 text-balance wrap-anywhere whitespace-normal"
                disabled={busy || !upgrade.offered}
                onClick={onUpgrade}
              >
                <ArrowCircleUp />
                Upgrade to {label} {to}
              </Button>
            )}
          </>
        )
      }
    >
      {progress}
      {last && (
        <Notice
          tone={last.tone}
          icon={last.tone === "danger" ? Warning : undefined}
          title={last.title}
        >
          {last.body}
        </Notice>
      )}
      {to && upgrade.targets.length > 1 && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-body text-muted-foreground">To</span>
          <Segments
            scrollable
            label="The release to upgrade to"
            value={to}
            options={upgrade.targets.map((target) => ({
              value: target.version,
              label: `${label} ${target.version}`,
            }))}
            onChange={onTo}
            disabled={busy}
          />
        </div>
      )}
      {to && report && <CheckReport report={report} />}
      {to && report && stopping.length > 0 && (
        <FormNote>
          {stopping.length === 1
            ? "One check stops the upgrade. Fix it on the server and check again."
            : `${stopping.length} checks stop the upgrade. Fix them on the server and check again.`}
        </FormNote>
      )}
      {to && protectedNote && (
        <FormNote>
          This connection is protected, so its server is not replaced from here. Turn Protection off
          on General to upgrade it; the checks can run either way.
        </FormNote>
      )}
      {to && !protectedNote && !mayChange && (
        <FormNote>The upgrade replaces the server, which your role may not do.</FormNote>
      )}
    </SettingSection>
  )
}

const VERDICT: Record<
  DbUpgradeCheck["verdict"],
  { icon: typeof CheckCircle; className: string; word: string }
> = {
  ok: { icon: CheckCircle, className: "text-success", word: "fine" },
  warning: { icon: Warning, className: "text-warning", word: "worth knowing" },
  blocker: { icon: CrossCircle, className: "text-destructive", word: "stops the upgrade" },
}

/** What the checks found, one line each, read before anything changes. */
function CheckReport({ report }: { report: DbUpgradeReport }) {
  return (
    <ul
      aria-label="What the checks found"
      data-slot="upgrade-report"
      className="animate-rise divide-y divide-hairline"
    >
      {report.checks.map((check) => {
        const mark = VERDICT[check.verdict]
        const Icon = mark.icon
        return (
          <li
            key={check.id}
            data-check={check.id}
            data-verdict={check.verdict}
            className="flex min-w-0 gap-3 py-3"
          >
            <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", mark.className)} />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-medium">
                {check.title}
                <span className="sr-only">, {mark.word}</span>
              </p>
              <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
                {check.detail}
              </p>
              {check.items && check.items.length > 0 && (
                <p className="font-id text-hint leading-relaxed wrap-anywhere text-muted-foreground">
                  <MonoValue value={check.items.join(" · ")} />
                </p>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * The old server, kept after an upgrade: where it is, and the two ways out —
 * finishing, which removes it, and reverting, which puts it back.
 */
function KeptSection({
  record,
  label,
  progress,
  busy,
  mayChange,
  protectedNote,
  onFinish,
  onRevert,
}: {
  record: DbUpgradeRecord
  label: string
  progress: React.ReactNode
  busy: boolean
  mayChange: boolean
  protectedNote: boolean
  onFinish: () => void
  onRevert: () => void
}) {
  const { href, conn } = useDatabase()
  const problem = keptProblem(record)
  const gone = record.previousState === "missing"
  return (
    <SettingSection
      id="kept"
      title={`${label} ${record.fromVersion} is kept`}
      state={keptWords(record)}
    >
      {progress}
      <p className="max-w-prose text-body leading-relaxed text-muted-foreground">
        {gone ? (
          <>
            The old server is gone, and {conn.name} runs {label} {record.toVersion}.
          </>
        ) : (
          <>
            It holds the data as it was at the upgrade. Revert goes back to it and discards what was
            written since; Finish removes it and its data.
          </>
        )}
        {record.safetyDump && (
          <>
            {" "}
            The safety dump is{" "}
            <TextLink href={href("backups")} className="font-id wrap-anywhere">
              <MonoValue value={record.safetyDump} />
            </TextLink>
            .
          </>
        )}
      </p>
      {problem && (
        <Notice tone="warning" icon={Warning} title={problem}>
          {gone
            ? "Its data volume is left as it was."
            : "It holds the port the new server answers on, so it cannot have started."}
        </Notice>
      )}
      {mayChange ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || record.previousState === "running"}
            onClick={onFinish}
          >
            <Check />
            Finish the upgrade
          </Button>
          {!gone && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || record.previousState === "running"}
              onClick={onRevert}
            >
              <RotateCounterClockwise />
              Revert to {label} {record.fromVersion}…
            </Button>
          )}
        </div>
      ) : (
        <FormNote>
          {protectedNote
            ? "This connection is protected, so its server is not replaced from here. Turn Protection off on General to finish or revert the upgrade."
            : "Finishing and reverting replace or remove a server, which your role may not do."}
        </FormNote>
      )}
    </SettingSection>
  )
}

/**
 * Going back to the kept server. What was written to the new one since the
 * upgrade is discarded with it, so a dump of it is taken first unless the
 * reader says otherwise.
 */
function RevertDialog({
  record,
  label,
  onStart,
  onClose,
}: {
  record: DbUpgradeRecord
  label: string
  onStart: (dumpFirst: boolean) => Promise<void>
  onClose: () => void
}) {
  const { conn, engine } = useDatabase()
  const [dumpFirst, setDumpFirst] = useState(true)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const database = conn.database || conn.name
  const run = async () => {
    setBusy(true)
    setRefusal(undefined)
    try {
      await onStart(dumpFirst)
      onClose()
    } catch (err) {
      setRefusal(errorMessage(err))
      setBusy(false)
    }
  }
  return (
    <TaskDialog
      title={`Revert to ${label} ${record.fromVersion}`}
      description={`Put ${record.previous} back in the place of ${label} ${record.toVersion}`}
      subject={{
        mark: <EngineMark engine={engine} size="sm" />,
        name: conn.name,
        facts: (
          <>
            <FormFact label="Back to" mono>
              {record.previous}
            </FormFact>
            {record.volume && (
              <FormFact label="Removes" mono>
                {record.volume}
              </FormFact>
            )}
          </>
        ),
      }}
      initialFocus="cancel"
      dirty={!dumpFirst}
      busy={busy}
      refusal={refusal}
      command="Revert"
      commandIcon={RotateCounterClockwise}
      destructive
      onRun={() => void run()}
      onClose={onClose}
    >
      <Notice
        tone="warning"
        icon={Warning}
        title={`What was written to ${label} ${record.toVersion} is discarded`}
      >
        {label} {record.fromVersion} comes back with the data it had at the upgrade. Anything
        written to {conn.name} since then is only in {label} {record.toVersion}, which is removed
        with its data volume.
      </Notice>
      <OptionList>
        <OptionRow
          title={`Take a dump of ${database} on ${label} ${record.toVersion} first`}
          hint="Kept with the other dumps as a safety dump. If it cannot be taken, nothing is reverted."
          checked={dumpFirst}
          onCheckedChange={setDumpFirst}
        />
      </OptionList>
    </TaskDialog>
  )
}
