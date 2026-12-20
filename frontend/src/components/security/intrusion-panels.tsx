"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { Fact } from "@/components/fact-line"
import { Play, RefreshClockwise, ShieldOff, Slash } from "@/components/icons"
import { get, post } from "@/lib/api"
import type { LensReading } from "@/lib/log/lenses"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { useViewState } from "@/lib/view-state"
import type { BlockedEntry, BlocksView, CrowdSecView, SSHDConfig, SuricataView } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import type { FindingAction } from "@/components/finding-list"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import type { ServiceLogsProps } from "@/components/logs/service-logs"
import { PageContext } from "@/components/page"
import { Status } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import { Tabs } from "@/components/ui/tabs"
import type { Verb } from "@/components/verbs"
import { BanDialog, banKey, type BanTarget } from "@/components/security/ban-dialog"
import { CrowdSecPanel } from "@/components/security/crowdsec-panel"
import { releaseDecisions } from "@/components/security/crowdsec-tables"
import { Fail2banPanel, useFail2banFixes } from "@/components/security/fail2ban-panel"
import { FAIL2BAN_LOG } from "@/components/security/host-logs"
import { IntrusionLog } from "@/components/security/intrusion-log"
import {
  ENGINE_NAME,
  intrusionFindings,
  posture,
  presentEngines,
  standings,
  tabFor,
  visibleTabs,
  type EngineId,
  type Fail2banStatus,
  type IntrusionFinding,
  type IntrusionTab,
} from "@/components/security/intrusion-model"
import { IntrusionOverview } from "@/components/security/intrusion-overview"
import { useHostLog } from "@/components/security/log-section"
import { Address } from "@/components/security/marks"
import { useSecurity } from "@/components/security/security-context"
import { SuricataPanel } from "@/components/security/suricata-panel"
import {
  HEAD_LINE,
  LogPaneWaiting,
  ReadingView,
  ViewHead,
  ViewBody,
  WorkbenchView,
} from "@/components/security/view-frame"

const LABELS: Record<IntrusionTab, string> = {
  overview: "Overview",
  fail2ban: ENGINE_NAME.fail2ban,
  crowdsec: ENGINE_NAME.crowdsec,
  suricata: ENGINE_NAME.suricata,
  log: "Log",
}

/**
 * Intrusion prevention: three tools that read different things, on one page
 * of the container page's family (`docker/container-detail.tsx`): the
 * identity line, a list of views kept in the address (`?tab=`), then the
 * open view.
 *
 * fail2ban reads this host's logs and bans what it saw misbehave; CrowdSec
 * reads them too and adds what other servers saw, enforced by bouncers;
 * Suricata reads the packets. They are not alternatives (a server can run all
 * three), so the page opens on what is true of them together: its line with
 * the worst thing true of any engine as its state and Ban as its command,
 * then the Overview, which is the findings, the three engine cards and every
 * address anything refuses. Each engine that is installed is a view of its
 * own; one that is not is a card among the engines with its way to install
 * it. The engines' logs are the Log view, a framed pane held to the window.
 *
 * Until 0.9.22 a picture stood under the line (the internet, this server and
 * a tile per engine, two of them "not installed" placeholders) and the
 * merged list was a fourth view behind a tab. `?tab=blocked` lands on the
 * Overview, where that list is now the main table, and `?tab=jails` on
 * fail2ban.
 */
export function IntrusionPanels() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const { exposure } = useSecurity()
  const client = exposure?.client
  const { confirm, dialog } = useConfirm()

  // One read of every engine's refused addresses, shared by the merged list
  // and by the ban form, which says what already holds an address.
  const blocks = usePoll<BlocksView>((signal) => get("/security/blocks", undefined, signal), 30_000)
  const fail2ban = usePoll<Fail2banStatus>((signal) => get("/fail2ban/", undefined, signal), 20_000)
  const crowdsec = usePoll<CrowdSecView>(
    (signal) => get("/security/crowdsec/", undefined, signal),
    20_000,
  )
  const suricata = usePoll<SuricataView>(
    (signal) => get("/security/suricata/", undefined, signal),
    20_000,
    [],
    { enabled: admin },
  )
  // sshd's password setting, for the one finding about a door no jail
  // watches. Its configuration names who holds keys, so it is an
  // administrator's read, and a reader is not told.
  const sshd = usePoll<SSHDConfig>((signal) => get("/ssh/config", undefined, signal), 0, [], {
    enabled: admin,
  })
  // fail2ban's log, read by its view's counts and by the Log view.
  const fail2banLog = useHostLog(FAIL2BAN_LOG, Boolean(fail2ban.data?.available))

  // An engine whose read failed has answered: the page stops waiting on it,
  // and its own view says what went wrong.
  const engines = standings({
    admin,
    fail2ban: fail2ban.data,
    crowdsec: crowdsec.data,
    suricata: suricata.data,
    failed: {
      fail2ban: Boolean(fail2ban.error),
      crowdsec: Boolean(crowdsec.error),
      suricata: Boolean(suricata.error),
    },
  })
  const state = posture(engines)

  // The view is in the address, replaced rather than pushed: a view is not a
  // place Back should step through. A link that names a view while the page
  // is open is followed.
  const requested = useSearchParams().get("tab")
  const [chosen, setChosen] = useState(() => tabFor(requested))
  const [seen, setSeen] = useState(requested)
  if (requested !== seen) {
    setSeen(requested)
    setChosen(tabFor(requested))
  }
  const tab = chosen
  const setTab = useCallback((next: string) => {
    const view = tabFor(next)
    setChosen(view)
    const url = new URL(window.location.href)
    if (view === "overview") url.searchParams.delete("tab")
    else url.searchParams.set("tab", view)
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  }, [])

  // The engines this host had the last time the page knew, so the list
  // holds its shape while the reads are out (D11) and moves only when an
  // engine has been installed or taken away since.
  const [remembered, remember] = useViewState<EngineId[]>("security.intrusion.engines", [])
  const present = presentEngines(engines)
  const presentKey = present?.join(",")
  useEffect(() => {
    if (presentKey !== undefined) remember(presentKey ? (presentKey.split(",") as EngineId[]) : [])
  }, [presentKey, remember])
  const tabs = visibleTabs(engines, tab, remembered)

  // A count on the fail2ban view opens the Log view narrowed to its lines.
  const [ask, setAsk] = useState<ServiceLogsProps["ask"]>()
  const [logSource, setLogSource] = useState<string>()
  // Counted apart from the ask, so one asked after the ask was let go is new.
  const asked = useRef(0)
  const pressLog = useCallback(
    (reading?: LensReading) => {
      setLogSource(fail2banLog.data?.id)
      if (reading) {
        asked.current += 1
        setAsk({
          key: String(asked.current),
          fields: reading.fields ?? {},
          levels: reading.levels ?? [],
        })
      }
      setTab("log")
    },
    [fail2banLog.data?.id, setTab],
  )
  // The pane takes the ask and the source as it mounts, and it mounts each
  // time the Log view opens: held after it closed, they narrowed again a log
  // the reader had since cleared, and put it back on fail2ban's lines.
  if (tab !== "log" && (ask || logSource)) {
    setAsk(undefined)
    setLogSource(undefined)
  }

  const refreshAll = () => {
    blocks.refresh()
    fail2ban.refresh()
    crowdsec.refresh()
    if (admin) suricata.refresh()
  }
  // What a ban, a release or a start changes: the engine it was made in and
  // the merged list.
  const changed = () => {
    blocks.refresh()
    fail2ban.refresh()
    crowdsec.refresh()
  }
  const fixes = useFail2banFixes(changed)

  // Who can take a ban by hand right now: CrowdSec while it runs, and each
  // jail of a running fail2ban. A stopped engine is never offered: a ban
  // handed to it would be refused, or held by nothing.
  const targets: BanTarget[] = [
    ...(crowdsec.data?.installed && crowdsec.data.active ? [{ engine: "crowdsec" as const }] : []),
    ...(fail2ban.data?.running
      ? fail2ban.data.jails
          .filter((jail) => !jail.error)
          .map((jail) => ({
            engine: "fail2ban" as const,
            jail: jail.name,
            banTime: jail.banTime,
          }))
      : []),
  ]
  const [banning, setBanning] = useState(false)
  const firstJail = targets.find((target) => target.engine === "fail2ban")
  const banFrom =
    tab === "fail2ban" && firstJail ? banKey(firstJail) : targets[0] && banKey(targets[0])

  const release = async (entry: BlockedEntry) => {
    for (const source of entry.sources) {
      if (source.engine !== "fail2ban") continue
      try {
        await post(`/fail2ban/${encodeURIComponent(source.ref)}/unban`, { ip: entry.value })
        notify.success(`${entry.value} released from ${source.ref}`)
      } catch (err) {
        notify.error("Could not release", err)
      }
    }
    // Every decision on the address under one question: a dialog per
    // decision replaced the one before it, and only the last was asked.
    const decisions = entry.sources.filter((source) => source.engine === "crowdsec")
    if (decisions.length > 0 && can("destructive")) {
      confirm({
        title: `Release ${entry.value}`,
        confirmLabel: "Release",
        description: (
          <p>
            {decisions.length > 1 ? `Its ${decisions.length} decisions are` : "The decision is"}{" "}
            deleted and the address may connect again.
          </p>
        ),
        action: async (c) => {
          try {
            return await releaseDecisions(
              decisions.map((source) => source.ref),
              entry.value,
              c,
            )
          } finally {
            changed()
          }
        },
      })
    }
    changed()
  }

  const remedy = (finding: IntrusionFinding): FindingAction | undefined => {
    const r = finding.remedy
    switch (r.kind) {
      case "start":
        return can("service.control")
          ? {
              label: finding.label,
              pending: fixes.busy === "start",
              onClick: () => fixes.start(),
            }
          : { label: "Open", onClick: () => setTab("fail2ban") }
      case "journal":
        return admin
          ? {
              label: finding.label,
              pending: fixes.busy === r.jail,
              onClick: () => fixes.journal(r.jail),
            }
          : undefined
      case "tab":
        // Install is an administrator's; a reader is opened the view that
        // names the package, as the Start remedy does.
        return {
          label: !admin && finding.label.startsWith("Install") ? "Open" : finding.label,
          onClick: () => setTab(r.tab),
        }
      case "href":
        return { label: finding.label, href: r.href }
      case "release":
        return r.entry.engines.includes("firewall")
          ? { label: "Open the firewall", href: "/network/firewall" }
          : admin &&
              (can("destructive") ||
                r.entry.sources.every((source) => source.engine !== "crowdsec"))
            ? { label: finding.label, onClick: () => release(r.entry) }
            : undefined
      case "none":
        return undefined
    }
  }

  const findings = intrusionFindings({
    engines,
    fail2ban: fail2ban.data,
    blocks: blocks.data,
    client,
    sshPasswords: sshd.data?.settings.some(
      (setting) => setting.key === "passwordauthentication" && setting.value === "yes",
    ),
  })

  const verbs: Verb[] = [
    // Ban is the line's command while the engines are read and whenever one
    // can take a ban; it goes once every engine has answered and none can.
    ...(admin && (targets.length > 0 || state === undefined)
      ? [
          {
            key: "ban",
            label: "Ban an address",
            short: "Ban",
            icon: Slash,
            inline: true,
            disabled: targets.length === 0,
            reason: targets.length === 0 ? "No engine is running to take a ban" : undefined,
            run: () => setBanning(true),
          },
        ]
      : []),
    { key: "refresh", label: "Read again", icon: RefreshClockwise, run: refreshAll },
    ...(fail2ban.data?.available && !fail2ban.data.running && can("service.control")
      ? [
          {
            key: "start-fail2ban",
            label: "Start fail2ban",
            icon: Play,
            disabled: Boolean(fixes.busy),
            run: () => void fixes.start(),
          },
        ]
      : []),
  ]
  const line = IdentityVerbs({ verbs, name: "intrusion prevention" })

  const views = tabs.map((key) => ({
    key,
    label: LABELS[key],
    count: key === "overview" && findings.length > 0 ? findings.length : undefined,
  }))

  return (
    <>
      <ViewHead pageViews>
        <PageContext eyebrow="Security" title="Intrusion prevention" />
        <IdentityHeader
          label="About intrusion prevention"
          slot="intrusion-identity"
          className={HEAD_LINE}
          fallback={ShieldOff}
          title="Intrusion prevention"
          state={
            state ? (
              <Status tone={state.tone} label={state.label} />
            ) : (
              <Status tone="unknown" label="reading" />
            )
          }
          facts={
            <>
              <Fact className="numeric">
                {blocks.data
                  ? `${plural(blocks.data.distinct, "address", "addresses")} refused`
                  : blocks.error
                    ? "refused addresses not read"
                    : "reading the engines"}
              </Fact>
              {client && (
                <Fact className="max-sm:hidden">
                  <span className="inline-flex items-center gap-1 align-top">
                    <span>you</span>
                    <Address ip={client} className="text-foreground" />
                  </span>
                </Fact>
              )}
            </>
          }
          command={line.command}
          menu={line.menu}
        />
      </ViewHead>

      <ViewBody>
        <Tabs pageViews value={tab} onValueChange={setTab} className="min-h-0 flex-1">
          <ViewTabList label="Views of intrusion prevention" views={views} value={tab} />

          <ReadingView value="overview" open={tab === "overview"}>
            <IntrusionOverview
              findings={findings}
              remedy={remedy}
              engines={engines}
              onOpen={setTab}
              blocks={blocks}
              client={client}
              admin={admin}
              destroy={can("destructive")}
              confirm={confirm}
              onChanged={changed}
            />
          </ReadingView>
          <ReadingView value="fail2ban" open={tab === "fail2ban"}>
            {tab === "fail2ban" && (
              <Fail2banPanel
                view={fail2ban}
                log={fail2banLog}
                onChanged={changed}
                onPress={pressLog}
              />
            )}
          </ReadingView>
          <ReadingView value="crowdsec" open={tab === "crowdsec"}>
            {tab === "crowdsec" && <CrowdSecPanel view={crowdsec} onChanged={changed} />}
          </ReadingView>
          <ReadingView value="suricata" open={tab === "suricata"}>
            {tab === "suricata" && <SuricataPanel view={suricata} />}
          </ReadingView>
          <WorkbenchView value="log">
            {tab === "log" &&
              // Until an engine gives the Log a source: fail2ban answering
              // "not installed" before CrowdSec does left an empty view.
              (state === undefined && !fail2ban.data?.available ? (
                <LogPaneWaiting label="Reading the engines' logs" />
              ) : (
                <IntrusionLog
                  fail2ban={fail2ban.data?.available ? fail2banLog : undefined}
                  crowdsec={Boolean(crowdsec.data?.installed)}
                  suricata={Boolean(admin && suricata.data?.installed)}
                  source={logSource}
                  ask={ask}
                  onChanged={changed}
                />
              ))}
          </WorkbenchView>
        </Tabs>
      </ViewBody>

      <BanDialog
        open={banning}
        onOpenChange={setBanning}
        targets={targets}
        initial={banFrom}
        blocks={blocks.data}
        onBanned={changed}
      />
      {dialog}
    </>
  )
}
