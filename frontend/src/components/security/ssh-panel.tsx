"use client"

import { PageViewsWaiting } from "@/components/page-views"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { CheckCircle, CrossCircle, Key, Route, TerminalWindow } from "@/components/icons"
import { get, post } from "@/lib/api"
import { EMPTY_FILTER, filterEquals } from "@/lib/log/filter"
import { lensFor, type LensReading } from "@/lib/log/lenses"
import { notify } from "@/lib/toast"
import { useSessionState } from "@/lib/view-state"
import type { Job, LoginSession, NetworkConfirmationView, SSHDConfig } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useDetailTab } from "@/components/detail-page"
import { JobConsole, useJobConsole } from "@/components/job-console"
import { LoadingRows } from "@/components/loading"
import { useLensReadings } from "@/components/logs/lens-readings"
import { withAsk } from "@/components/logs/logs-model"
import type { LogFilterState } from "@/components/logs/types"
import { PageContext } from "@/components/page"
import { AUTH_LOG } from "@/components/security/host-logs"
import { useAddressLineVerbs, useHostLog, useReadingPress } from "@/components/security/log-section"
import { BASTION_PROFILE, jumpProfiled } from "@/components/security/bastion"
import { draftAfterJob, draftValues } from "@/components/security/ssh-model"
import { SSHIdentity, SSHIdentityWaiting } from "@/components/security/ssh-identity"
import { SSHOverview } from "@/components/security/ssh-overview"
import { SSHSettings } from "@/components/security/ssh-settings"
import { SSH_LOG_KEY, SSHLog } from "@/components/security/ssh-log"
import { ApplyReview } from "@/components/security/ssh-review"
import { SSHAbsent, SSHInvalid } from "@/components/security/ssh-states"
import {
  ReadingView,
  ViewHead,
  ViewInstead,
  ViewBody,
  WorkbenchView,
} from "@/components/security/view-frame"
import { SettingsExit } from "@/components/settings/save-bar"
import { EmptyState, ErrorState } from "@/components/state"
import { ViewTabList } from "@/components/tabs"
import { Tabs } from "@/components/ui/tabs"
import type { VerbSpec } from "@/components/verbs"

const VIEWS = ["overview", "settings", "log"] as const

const AUTH_LENS = lensFor("auth")

/**
 * The auth lens's readings that are about SSH: who got in, who tried, under
 * which names, from how many places. Its sudo failures are a reading of the
 * host's accounts rather than of sshd, and are one quick view away in the log.
 */
const SSH_READINGS = ["accepted", "failed", "invalid", "attackers"]

/**
 * The lines whose address a deny answers: a wrong password, an account that
 * does not exist, a connection that ran out of tries or gave up before
 * authenticating. A login is not one of them: the address a deploy key or
 * the operator signs in from is the last one to refuse.
 */
const ATTACKS = [
  "ssh_failed",
  "ssh_invalid_user",
  "ssh_max_attempts",
  "ssh_preauth_closed",
  "ssh_scan",
]

/**
 * The SSH server's own page, which is where a single-server operator is
 * actually attacked. The firewall decides who may knock; sshd decides what
 * happens next.
 *
 * It opens on sshd's line (`ssh-identity.tsx`), the run console while a
 * change is being applied, then three views kept in the address as `?tab=`:
 * Overview reads what is wrong and how a login gets in, the last day's counts,
 * who holds a key, who is signed in and the host's own keys
 * (`ssh-overview.tsx`); Settings is the staged form with its review
 * (`ssh-settings.tsx`, `ssh-review.tsx`); Log is the auth log as a workbench
 * (`ssh-log.tsx`). The draft lives here, above the views, so it survives a
 * switch to the Overview and back, and the list marks Settings while it
 * holds unsaved changes. `?setting=<key>` opens Settings on that directive.
 */
export function SSHPanel() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const { data, error, loading, refresh } = usePoll<SSHDConfig>(
    (signal) => get("/ssh/config", undefined, signal),
    0,
    [],
    { enabled: admin },
  )
  // Who is signed in is asked beside the settings, unless there turns out to
  // be no sshd to sign in through, and the Overview's tables wait for its
  // first answer: a session landing after they were drawn put a table beside
  // the ways in, which narrowed them, and pushed Authorized keys down under
  // the reader. Settings and the Log need no sessions and do not wait for them.
  const sessions = usePoll<LoginSession[]>(
    (signal) => get("/ssh-sessions", undefined, signal),
    30_000,
    [],
    { enabled: admin && data?.available !== false },
  )
  const [sessionsRead, setSessionsRead] = useState(false)
  if (!sessionsRead && (sessions.data !== undefined || sessions.error !== undefined))
    setSessionsRead(true)
  const header = <PageContext eyebrow="Security" title="SSH" />

  if (!admin) {
    return (
      <Frame header={header}>
        <ViewInstead>
          <EmptyState
            icon={TerminalWindow}
            title="SSH needs the admin capability"
            description="Its settings name who holds a key, and its log records what was typed at the login prompt."
          />
        </ViewInstead>
      </Frame>
    )
  }
  const waiting = (
    <Frame header={header} line={<SSHIdentityWaiting />}>
      <ViewBody>
        <PageViewsWaiting className="min-h-0 flex-1">
          <div data-slot="ssh-waiting">
            <LoadingRows rows={8} hold />
          </div>
        </PageViewsWaiting>
      </ViewBody>
    </Frame>
  )
  if (loading && !data) return waiting
  if (error && !data) {
    return (
      <Frame header={header}>
        <ViewInstead>
          <ErrorState error={error} onRetry={refresh} retryable />
        </ViewInstead>
      </Frame>
    )
  }
  if (!data?.available) {
    return (
      <Frame header={header}>
        <ViewInstead>
          <SSHAbsent config={data} />
        </ViewInstead>
      </Frame>
    )
  }
  return (
    <SSHBody
      config={data}
      header={header}
      refresh={refresh}
      sessions={sessions.data}
      sessionsRead={sessionsRead}
    />
  )
}

/**
 * Whether the log's filter holds what a day's count asked for: the fields
 * and levels the press sets (`useReadingPress`), whatever words are typed
 * over them.
 */
function holds(filter: LogFilterState, reading: LensReading) {
  // A count that narrows nothing would match every unfiltered log.
  if (Object.keys(reading.fields ?? {}).length === 0 && !reading.levels?.length) return false
  return filterEquals(
    filter,
    withAsk(filter, { fields: reading.fields ?? {}, levels: reading.levels ?? [] }),
  )
}

/**
 * Whether the log shows what a day's count says: what it asked for and no
 * words typed. A press on the drawn count lets its fields go and keeps typed
 * words, so with words it would not show every line, as its name says.
 */
function asksFor(filter: LogFilterState, reading: LensReading) {
  return filter.q === "" && filter.exclude === "" && holds(filter, reading)
}

/** The page's head over whatever stands under it, on the views' column (`view-frame.tsx`). */
function Frame({
  header,
  line,
  children,
}: {
  header: React.ReactNode
  line?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <>
      <ViewHead>
        {header}
        {line}
      </ViewHead>
      {children}
    </>
  )
}

function SSHBody({
  config,
  header,
  refresh,
  sessions,
  sessionsRead,
}: {
  config: SSHDConfig
  header: React.ReactNode
  refresh: () => void
  /** Who is signed in now, as its first read answered it and every poll since. */
  sessions?: LoginSession[]
  /** The first read of who is signed in has answered, or failed. */
  sessionsRead: boolean
}) {
  const { can } = useAuth()
  const [tab, setTab] = useDetailTab(VIEWS)
  const [pending, setPending] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState(false)
  const [focus, setFocus] = useState<{ key: string; n: number }>()

  // The network journal's temporary apply covers sshd too: where the host can
  // run the independent watchdog, a change is kept only once this session
  // returns a fresh dashboard response, and restored by the host otherwise.
  const recovery = usePoll<NetworkConfirmationView>(
    (signal) => get("/network/changes/current", undefined, signal),
    0,
  )
  const recoverable = recovery.data?.available === true
  const console_ = useJobConsole()
  const jobs = usePoll<Job[]>((signal) => get<Job[]>("/jobs/", undefined, signal), 5000, [], {
    key: "/jobs",
  })
  const authLog = useHostLog(AUTH_LOG)
  const readings = useLensReadings(authLog.data?.id ?? "", AUTH_LENS, {
    forcedLens: "auth",
    only: SSH_READINGS,
    enabled: Boolean(authLog.data),
  })
  const lineVerbs = useAddressLineVerbs({ comment: "blocked from the auth log", blockOn: ATTACKS })
  const [ask, narrow, dropAsk] = useReadingPress()

  // The effective configuration is only right once sshd has reloaded.
  const jobStatus = console_.job?.status
  useEffect(() => {
    if (jobStatus === "succeeded") refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the job's edge into success reads again; refresh is the poll's
  }, [jobStatus])

  // A link to a directive (`?setting=`) opens Settings on it, noticed as it
  // arrives so the first frame is already the right view.
  const wanted = useSearchParams().get("setting")
  const [arrived, setArrived] = useState<string | null>(null)
  const [forced, setForced] = useState(false)
  if (wanted !== arrived) {
    setArrived(wanted)
    if (wanted) {
      setForced(true)
      setFocus((previous) => ({ key: wanted, n: (previous?.n ?? 0) + 1 }))
    }
  }
  const view = forced ? "settings" : tab
  const choose = useCallback(
    (next: string) => {
      setForced(false)
      setTab(next)
    },
    [setTab],
  )
  const openSetting = useCallback(
    (key: string) => {
      choose("settings")
      setFocus((previous) => ({ key, n: (previous?.n ?? 0) + 1 }))
    },
    [choose],
  )

  // The pane takes an ask as it mounts, and it mounts each time the Log view
  // opens: an ask still held when the reader came back re-narrowed a log
  // they had since cleared.
  if (view !== "log" && ask) dropAsk()

  // The count the log is narrowed to, drawn pressed on the Overview: read
  // from the Log's own filter, kept for the tab, so a narrowing cleared or
  // changed in the Log, or one asked but left before the pane took it, is
  // not drawn as pressed, and one kept from an earlier visit is. Two counts
  // can ask the same lines (failed attempts, attackers): the one pressed on
  // this visit is drawn, else the first.
  const [logFilter] = useSessionState<LogFilterState>(`${SSH_LOG_KEY}.filter`, EMPTY_FILTER)
  // `taken` once the Log's filter has held the press: from then it is let go
  // the moment the filter stops holding it, on any view, so a narrowing the
  // reader picks in the Log afterwards is drawn as theirs. Before that the
  // pane may not have taken it yet, so it is let go only away from the Log.
  // Words typed over it do not let it go: they narrow it, and cleared, the
  // count pressed is drawn again.
  const [chosen, setChosen] = useState<{ id: string; taken: boolean }>()
  const counts = readings.tiles.map(({ reading }) => reading)
  if (chosen) {
    const reading = counts.find((candidate) => candidate.id === chosen.id)
    const kept = Boolean(reading && holds(logFilter, reading))
    const next = kept
      ? chosen.taken
        ? chosen
        : { ...chosen, taken: true }
      : chosen.taken || view !== "log"
        ? undefined
        : chosen
    if (next !== chosen) setChosen(next)
  }
  const narrowedTo = counts.filter((reading) => asksFor(logFilter, reading))
  const pressed = (narrowedTo.find((reading) => reading.id === chosen?.id) ?? narrowedTo[0])?.id

  // A press opens the Log on the lines a count counts; the pressed count
  // pressed again opens it on every line.
  const press = (reading: LensReading) => {
    if (pressed === reading.id) {
      narrow()
      setChosen(undefined)
    } else {
      narrow(reading)
      setChosen({ id: reading.id, taken: false })
    }
    choose("log")
  }

  // The change an apply job carries, until the job ends: a job that fails
  // has put the previous files back, and its change is staged again so a
  // refusal after the write keeps the draft as a refusal before it does.
  const [sent, setSent] = useState<{ job: string; changes: Record<string, string> }>()
  if (sent && console_.job?.id === sent.job) {
    const after = draftAfterJob(pending, sent.changes, console_.job.status)
    if (after) {
      setSent(undefined)
      if (after !== pending) setPending(after)
    }
  }

  const stage = (changes: Record<string, string>) =>
    setPending((previous) => ({ ...previous, ...changes }))
  const changes = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(pending).filter(([key, value]) =>
          config.settings.some((setting) => setting.key === key && setting.value !== value),
        ),
      ),
    [pending, config],
  )
  const staged = useMemo(() => new Set(Object.keys(changes)), [changes])
  const dirty = staged.size > 0

  // The bar's Save waits on the review: it resolves when the change was sent,
  // or when the reader closed the review without applying.
  const [reviewing, setReviewing] = useState(false)
  const settle = useRef<((applied: boolean) => void) | undefined>(undefined)
  const answer = (applied: boolean) => {
    settle.current?.(applied)
    settle.current = undefined
  }
  const review = () =>
    new Promise<boolean>((resolve) => {
      settle.current = resolve
      setReviewing(true)
    })

  const start = async () => {
    const unit = config.service?.unit
    if (!unit) return
    setStarting(true)
    try {
      await post(`/systemd/${encodeURIComponent(unit)}/start`)
      notify.success("sshd started")
      refresh()
    } catch (err) {
      notify.error("Could not start sshd", err)
    } finally {
      setStarting(false)
    }
  }

  const jumpable = config.settings.some((s) => s.key === "allowtcpforwarding")
  const profiled = jumpProfiled(draftValues(config, pending))
  const canStart = can("service.control")
  const stopped = config.service !== undefined && !config.service.running
  const verbs: VerbSpec[] = [
    ...(jumpable && !profiled
      ? [
          {
            key: "jump",
            label: "Use it as a jump host",
            icon: Route,
            run: () => {
              stage(BASTION_PROFILE)
              choose("settings")
            },
          },
        ]
      : []),
    ...(stopped && canStart
      ? [{ key: "key", label: "Add a key", icon: Key, href: "/system-users", internal: true }]
      : []),
    ...(config.service
      ? [
          {
            key: "service",
            label: "Service details",
            icon: TerminalWindow,
            href: `/processes/services/${encodeURIComponent(config.service.unit)}`,
            internal: true,
          },
        ]
      : []),
    ...(jobs.data ?? [])
      .filter((job) => job.kind.startsWith("ssh."))
      .slice(0, 3)
      .map((job) => ({
        key: `job-${job.id}`,
        label: job.title,
        icon: job.status === "failed" ? CrossCircle : CheckCircle,
        group: "Recent",
        run: () => console_.open(job.id),
      })),
  ]

  const logUnread =
    authLog.error && !authLog.data
      ? `The auth log could not be read: ${authLog.error.message}`
      : undefined
  const views = [
    { key: "overview" as const, label: "Overview" },
    {
      key: "settings" as const,
      label: "Settings",
      ...(dirty && { dot: { tone: "warning" as const, label: "Unsaved changes" } }),
    },
    { key: "log" as const, label: "Log" },
  ]

  return (
    <>
      <SettingsExit edits={dirty ? ["sshd settings"] : []} />
      <Frame
        header={header}
        line={
          <>
            <SSHIdentity
              config={config}
              verbs={verbs}
              canStart={canStart}
              starting={starting}
              onStart={() => void start()}
            />
            <JobConsole
              job={console_.job}
              lines={console_.lines}
              onDismiss={console_.dismiss}
              onCancel={console_.cancel}
            />
            {config.invalid && (
              <SSHInvalid message={config.invalid} onOpen={() => choose("settings")} />
            )}
          </>
        }
      >
        <ViewBody>
          <Tabs pageViews value={view} onValueChange={choose} className="min-h-0 flex-1">
            <ViewTabList label="Views of sshd" views={views} value={view} />

            <ReadingView value="overview" open={view === "overview"}>
              <SSHOverview
                config={config}
                staged={staged}
                readings={readings}
                logUnread={logUnread}
                pressed={pressed}
                sessions={sessions}
                sessionsRead={sessionsRead}
                onSetting={openSetting}
                onPress={press}
              />
            </ReadingView>

            <ReadingView value="settings" open={view === "settings"}>
              <SSHSettings
                config={config}
                pending={pending}
                onStage={stage}
                onDiscard={() => setPending({})}
                saving={busy}
                onSave={review}
                focus={focus}
              />
            </ReadingView>

            <WorkbenchView value="log">
              {view === "log" && (
                <SSHLog log={authLog} ask={ask} lineVerbs={lineVerbs} readings={readings} />
              )}
            </WorkbenchView>
          </Tabs>
        </ViewBody>
      </Frame>

      {reviewing && (
        <ApplyReview
          config={config}
          changes={changes}
          recoverable={recoverable}
          onBusy={setBusy}
          onClose={() => {
            setReviewing(false)
            answer(false)
          }}
          onApplied={(job) => {
            console_.attach(job)
            setSent({ job: job.id, changes })
            setPending({})
            setReviewing(false)
            answer(true)
          }}
        />
      )}
    </>
  )
}
