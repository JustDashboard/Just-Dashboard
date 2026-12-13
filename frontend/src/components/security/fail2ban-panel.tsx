"use client"

import { useState } from "react"
import Link from "next/link"
import { Slash } from "@/components/icons"
import { post } from "@/lib/api"
import { plural, relativeTime } from "@/lib/format"
import { lensFor, type LensReading } from "@/lib/log/lenses"
import { notify } from "@/lib/toast"
import type { JailJournalResult } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import type { PollState } from "@/hooks/use-poll"
import { CopyButton } from "@/components/copy"
import { Fact } from "@/components/fact-line"
import { InstallHandoff } from "@/components/install-handoff"
import { useLensReadings } from "@/components/logs/lens-readings"
import type { ServiceLogSource } from "@/components/logs/service-logs"
import { MissingThing } from "@/components/missing-thing"
import { Section } from "@/components/section"
import { ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { DayCounts, DayCountsWaiting } from "@/components/security/day-counts"
import { EngineHead } from "@/components/security/engine-head"
import { LoadingRows } from "@/components/loading"
import {
  fail2banFault,
  fail2banSilentWord,
  type Fail2banStatus,
} from "@/components/security/intrusion-model"
import { JailsTable } from "@/components/security/jail-panel"
import { OffendersPanel } from "@/components/security/offenders-panel"
import { useSecurity } from "@/components/security/security-context"

const FAIL2BAN_UNIT = "fail2ban.service"
const FAIL2BAN_LENS = lensFor("fail2ban")

/** Each count's own hue (§10): the figure and its trend are drawn in it. */
const HUES: Record<string, string> = {
  bans: "var(--tag-amber)",
  strikes: "var(--tag-blue)",
  unbans: "var(--tag-green)",
  errors: "var(--tag-red)",
}

/**
 * What mends a silent fail2ban: Start, for a stopped one, behind
 * `service.control`; and pointing a jail at the journal, for a host that
 * keeps no log file where the jail looks (Debian 12 and Ubuntu 22.04 as
 * shipped on a host without rsyslog, where fail2ban refuses to start at all).
 * The server writes `backend = systemd` to its drop-in, tests the whole
 * configuration with `fail2ban-client -t` (putting the file back if it does
 * not load), then reloads that jail or starts fail2ban.
 */
export function useFail2banFixes(onChanged: () => void) {
  const [busy, setBusy] = useState<"start" | string>()
  const start = async () => {
    setBusy("start")
    try {
      await post(`/systemd/${encodeURIComponent(FAIL2BAN_UNIT)}/start`)
      notify.success("fail2ban started")
      onChanged()
    } catch (err) {
      notify.error("Could not start fail2ban", err)
    } finally {
      setBusy(undefined)
    }
  }
  const journal = async (jail: string) => {
    setBusy(jail)
    try {
      const res = await post<JailJournalResult>(`/fail2ban/${encodeURIComponent(jail)}/journal`, {})
      const done = res.restarted ? "fail2ban started" : `${jail} reloaded`
      if (res.warning) notify.warning(`${jail} reads the journal`, { description: res.warning })
      else
        notify.success(`${jail} reads the journal`, {
          description: `Written to ${res.file}; ${done}.`,
        })
      onChanged()
    } catch (err) {
      notify.error(`Could not point ${jail} at the journal`, err)
    } finally {
      setBusy(undefined)
    }
  }
  return { busy, start, journal }
}

/**
 * fail2ban, as the Intrusion page's view of it: its line (running, version,
 * jails, since), the last day's counts as the view's headline figures, the
 * jails as a table, and who keeps coming back. Its log is the page's Log
 * view, which every count here opens narrowed to what it counts (`onPress`).
 *
 * It used to open on a second identity line over four stretched tiles, the
 * jails as cards with an arrow, the offenders and its log at the foot. An
 * installed fail2ban that does not answer is a designed state of its own,
 * with the server's reason (its unit and journal) and the one control that
 * fixes it; one that is not installed is the install step for this host's
 * family, with EPEL first on the RHEL family where fail2ban lives there.
 */
export function Fail2banPanel({
  view,
  log,
  onChanged,
  onPress,
}: {
  view: PollState<Fail2banStatus>
  /** fail2ban's log as `useHostLog` found it, read for the day's counts. */
  log: PollState<ServiceLogSource>
  /** Something that holds an address changed: the merged list is stale too. */
  onChanged: () => void
  /** A count pressed: the Log view, narrowed to its lines. */
  onPress: (reading?: LensReading) => void
}) {
  const { can } = useAuth()
  const { exposure } = useSecurity()
  const { data, error, loading } = view
  const readings = useLensReadings(log.data?.id ?? "", FAIL2BAN_LENS, {
    forcedLens: "fail2ban",
    enabled: Boolean(log.data) && Boolean(data?.running),
  })

  if (loading && !data) return <Fail2banWaiting />
  if (error && !data) return <ErrorState error={error} onRetry={view.refresh} retryable />
  if (!data) return null

  if (!data.available) return <Fail2banInstall status={data} onInstalled={onChanged} />
  if (!data.running) return <Fail2banSilent status={data} onChanged={onChanged} onLog={onPress} />

  const jails = data.jails
  const logsTo =
    data.logTarget === "SYSTEMD-JOURNAL"
      ? "logs to the journal"
      : data.logTarget === "SYSLOG"
        ? "logs to syslog"
        : undefined

  return (
    <>
      <EngineHead
        id="fail2ban"
        name="fail2ban"
        state={<Status tone="running" label="running" />}
        facts={
          <>
            {data.version && <Fact className="numeric">{data.version}</Fact>}
            <Fact className="numeric">{plural(jails.length, "jail")}</Fact>
            {data.since && <Fact>since {relativeTime(data.since)}</Fact>}
            {logsTo && <Fact>{logsTo}</Fact>}
          </>
        }
      />

      <DayCounts
        readings={readings}
        hues={HUES}
        onPick={onPress}
        actions={<LogButton onPress={() => onPress()} />}
      />

      <JailsTable
        jails={jails}
        canManage={can("system.admin")}
        clientIp={exposure?.client}
        onChanged={onChanged}
      />

      <OffendersPanel onBlocked={onChanged} />
    </>
  )
}

/** The day counts' way to the whole log, the head's one command. */
function LogButton({ onPress }: { onPress?: () => void }) {
  return (
    <Button size="xs" variant="ghost" disabled={!onPress} onClick={onPress}>
      Log
    </Button>
  )
}

/**
 * The view while its read is out, in the loaded view's order: the engine's
 * line, the day's four figures under their head with its Log drawn (disabled,
 * so the head is as tall on a touch screen, where the button is 32px), and the
 * jails' head over grey rows where the table's head and rows will stand, so
 * nothing above the rows moves as it lands. Its rows say what is being read.
 */
function Fail2banWaiting() {
  return (
    <>
      <EngineHead
        id="fail2ban"
        name="fail2ban"
        state={<Status tone="unknown" label="reading" />}
        facts={<span>&nbsp;</span>}
      />
      <DayCountsWaiting actions={<LogButton />} />
      <Section title="Jails">
        <LoadingRows rows={4} hold label="Reading fail2ban" />
      </Section>
    </>
  )
}

/**
 * fail2ban is not on this host: the install for its family, and the line to
 * type for anybody who would rather. On the RHEL family fail2ban is EPEL's,
 * and one transaction cannot install from a repository it is enabling, so
 * EPEL is the first step and fail2ban the second, read again in between.
 */
function Fail2banInstall({
  status,
  onInstalled,
}: {
  status: Fail2banStatus
  onInstalled: () => void
}) {
  const install = status.install
  const epel = Boolean(install?.epel)
  return (
    <InstallHandoff
      pkg={epel ? "epel-release" : "fail2ban"}
      products={["fail2ban"]}
      icon={Slash}
      title={epel ? "fail2ban needs EPEL on this host" : "fail2ban is not installed"}
      onInstalled={onInstalled}
      phases={false}
      size="page"
    >
      {epel
        ? "fail2ban comes from EPEL here. Install EPEL, then fail2ban."
        : "It bans an address after a few failed logins."}
      {install?.command && (
        <span className="mt-3 flex min-w-0 items-center gap-2">
          <code className="min-w-0 font-mono text-hint break-all text-foreground">
            {install.command}
          </code>
          <CopyButton text={install.command} label="Copy the install command" />
        </span>
      )}
    </InstallHandoff>
  )
}

/**
 * fail2ban is installed and its status could not be read. The server says
 * why from its unit and journal (`fault`): a jail on a log this host does not
 * keep, a configuration that does not load, a stopped service or a socket
 * that will not answer. The one control that fixes it is the step; the
 * client's own words are behind "What the server said".
 */
function Fail2banSilent({
  status,
  onChanged,
  onLog,
}: {
  status: Fail2banStatus
  onChanged: () => void
  onLog: () => void
}) {
  const { can } = useAuth()
  const fixes = useFail2banFixes(onChanged)
  const fault = fail2banFault(status.fault)
  const remedy = fault.remedy
  const step =
    remedy.kind === "start" && can("service.control") ? (
      <Button
        size="lg"
        onClick={() => void fixes.start()}
        pending={fixes.busy === "start"}
        disabled={Boolean(fixes.busy)}
      >
        Start
      </Button>
    ) : remedy.kind === "journal" && can("system.admin") ? (
      <Button
        size="lg"
        onClick={() => void fixes.journal(remedy.jail)}
        pending={fixes.busy === remedy.jail}
        disabled={Boolean(fixes.busy)}
      >
        Read the journal
      </Button>
    ) : undefined
  return (
    <>
      <EngineHead
        id="fail2ban"
        name="fail2ban"
        state={<Status tone="warning" label={fail2banSilentWord(status)} />}
        facts={
          <>
            {status.version && <Fact className="numeric">{status.version}</Fact>}
            <Fact>installed</Fact>
          </>
        }
      />
      <MissingThing
        thing="fail2ban"
        title={fault.title}
        reason={status.fault?.reason ?? "stopped"}
        size="page"
        raw={status.fault?.said ?? status.error}
        step={step}
        more={
          <>
            <Button size="default" variant="outline" onClick={onLog}>
              Log
            </Button>
            <Button size="default" variant="ghost" asChild>
              <Link href={`/processes/services/${encodeURIComponent(FAIL2BAN_UNIT)}`}>Service</Link>
            </Button>
          </>
        }
      >
        {fault.detail}
      </MissingThing>
    </>
  )
}
