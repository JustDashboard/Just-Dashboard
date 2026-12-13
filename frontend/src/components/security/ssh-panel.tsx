"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { CheckCircle, CrossCircle, Key, Route, TerminalWindow } from "@/components/icons"
import { get, post } from "@/lib/api"
import { lensFor, type LensReading } from "@/lib/log/lenses"
import { notify } from "@/lib/toast"
import type { Job, LoginSession, NetworkConfirmationView, SSHDConfig } from "@/lib/types"
import { cn } from "@/lib/utils"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useDetailTab } from "@/components/detail-page"
import { JobConsole, useJobConsole } from "@/components/job-console"
import { LoadingRows } from "@/components/loading"
import { useLensReadings } from "@/components/logs/lens-readings"
import { PageContext } from "@/components/page"
import { SaveBarProvider } from "@/components/settings/save-bar"
import { AUTH_LOG } from "@/components/security/host-logs"
import { useAddressLineVerbs, useHostLog, useReadingPress } from "@/components/security/log-section"
import { BASTION_PROFILE, jumpProfiled } from "@/components/security/bastion"
import { draftAfterJob, draftValues } from "@/components/security/ssh-model"
import { SSHIdentity, SSHIdentityWaiting } from "@/components/security/ssh-identity"
import { SSHOverview } from "@/components/security/ssh-overview"
import { SSHSettings } from "@/components/security/ssh-settings"
import { SSHLog } from "@/components/security/ssh-log"
import { ApplyReview } from "@/components/security/ssh-review"
import { SSHAbsent, SSHInvalid } from "@/components/security/ssh-states"
import { EmptyState, ErrorState } from "@/components/state"
import { ViewTabList } from "@/components/tabs"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import type { VerbSpec } from "@/components/verbs"

/** The page's gutter, said once for the head, the strip and the reading views. */
const GUTTER = "px-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]"

/**
 * The line and the strip stand on the reading views' own column, so the page
 * has one left edge at every width rather than a head at the sheet's edge
 * over a column centred under it. A workbench view still takes the sheet.
 */
const HEAD = "mx-auto w-full max-w-[1440px]"

/** A workbench view's box: the sheet's edges and the window's height, no frame of its own. */
const WORKBENCH_PANE = "flex min-h-0 flex-1 flex-col bg-card"

/** A reading view's column: one left edge and one width for every block in it. */
const READING = cn("mx-auto w-full max-w-[1440px] py-6 md:py-8", GUTTER)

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
 * switch to the Overview and back, and the strip marks Settings while it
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
  const header = <PageContext eyebrow="Security" title="SSH" />

  if (!admin) {
    return (
      <Frame header={header}>
        <div className={cn(HEAD, "py-6", GUTTER)}>
          <EmptyState
            icon={TerminalWindow}
            title="SSH needs the admin capability"
            description="Its settings name who holds a key, and its log records what was typed at the login prompt."
          />
        </div>
      </Frame>
    )
  }
  if (loading && !data) {
    return (
      <Frame header={header} line={<SSHIdentityWaiting />}>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-slot="ssh-waiting">
          {/* The strip's own box, so nothing moves when the views land. */}
          <div
            aria-hidden
            className={cn(HEAD, "mt-3 box-content h-10 shrink-0 border-b border-hairline")}
          />
          <div className={READING}>
            <LoadingRows rows={8} hold />
          </div>
        </div>
      </Frame>
    )
  }
  if (error && !data) {
    return (
      <Frame header={header}>
        <div className={cn(HEAD, "py-6", GUTTER)}>
          <ErrorState error={error} onRetry={refresh} retryable />
        </div>
      </Frame>
    )
  }
  if (!data?.available) {
    return (
      <Frame header={header}>
        <div className={cn(HEAD, "py-6", GUTTER)}>
          <SSHAbsent config={data} />
        </div>
      </Frame>
    )
  }
  return <SSHBody config={data} header={header} refresh={refresh} />
}

/** The page's head over whatever stands under it, in the page's gutter. */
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
      <div className={cn(HEAD, "flex min-w-0 shrink-0 flex-col gap-4 pt-5 md:pt-6", GUTTER)}>
        {header}
        {line}
      </div>
      {children}
    </>
  )
}

function SSHBody({
  config,
  header,
  refresh,
}: {
  config: SSHDConfig
  header: React.ReactNode
  refresh: () => void
}) {
  const { can } = useAuth()
  const [tab, setTab] = useDetailTab(VIEWS)
  const [pending, setPending] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState(false)
  const [focus, setFocus] = useState<{ key: string; n: number }>()
  const [pressed, setPressed] = useState<string>()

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
  const sessions = usePoll<LoginSession[]>(
    (signal) => get("/ssh-sessions", undefined, signal),
    30_000,
  )
  const authLog = useHostLog(AUTH_LOG)
  const readings = useLensReadings(authLog.data?.id ?? "", AUTH_LENS, {
    forcedLens: "auth",
    only: SSH_READINGS,
    enabled: Boolean(authLog.data),
  })
  const lineVerbs = useAddressLineVerbs({ comment: "blocked from the auth log", blockOn: ATTACKS })
  const [ask, narrow] = useReadingPress()

  // The effective configuration is only right once sshd has reloaded.
  const jobStatus = console_.job?.status
  useEffect(() => {
    if (jobStatus === "succeeded") refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const press = (reading: LensReading) => {
    narrow(reading)
    setPressed(reading.id)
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
  const reading = (name: (typeof VIEWS)[number]) =>
    cn("min-h-0 flex-1 overflow-y-auto", view === name && "animate-rise")

  return (
    <SaveBarProvider>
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
        <Tabs value={view} onValueChange={choose} className="flex min-h-0 flex-1 flex-col gap-0">
          <ViewTabList
            label="Views of sshd"
            views={views}
            value={view}
            className={cn(HEAD, "mt-3", GUTTER)}
          />

          <TabsContent value="overview" className={reading("overview")}>
            <div className={READING}>
              <SSHOverview
                config={config}
                staged={staged}
                readings={readings}
                logUnread={logUnread}
                pressed={pressed}
                sessions={sessions.data}
                onSetting={openSetting}
                onPress={press}
              />
            </div>
          </TabsContent>

          <TabsContent value="settings" className={reading("settings")}>
            <div className={READING}>
              <SSHSettings
                config={config}
                pending={pending}
                onStage={stage}
                onDiscard={() => setPending({})}
                saving={busy}
                onSave={review}
                focus={focus}
              />
            </div>
          </TabsContent>

          <TabsContent value="log" className={WORKBENCH_PANE}>
            {view === "log" && (
              <SSHLog log={authLog} ask={ask} lineVerbs={lineVerbs} readings={readings} />
            )}
          </TabsContent>
        </Tabs>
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
    </SaveBarProvider>
  )
}
