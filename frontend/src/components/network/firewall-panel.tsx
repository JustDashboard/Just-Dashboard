"use client"

import { StaleNotice } from "@/components/stale"
import { Explain } from "@/components/explain"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useFilterHistory } from "@/components/workspace/history"
import { useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useBelow } from "@/lib/breakpoints"
import { PaneBar, type PaneStop } from "@/components/phone-panes"
import { FirewallRules } from "./firewall-rules"
import { forgetSessionState, useSessionState } from "@/lib/view-state"
import {
  FirewallCheck,
  SettingsSliders,
  LockClosed,
  Logs,
  RefreshClockwise,
  RotateCounterClockwise,
  Shield,
  ShieldOff,
  Warning,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { del, post } from "@/lib/api"
import { lensFor, type LensReading } from "@/lib/log/lenses"
import type { FirewallRule, FirewallStatus, LogLine } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { ConfirmDialog, useConfirm, type ConfirmRequest } from "@/components/confirm-dialog"

import { PageContext } from "@/components/page"

import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { GroupSection } from "@/components/network/group-section"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { AddRuleDialog, EditRuleDialog, type RuleHandoff } from "@/components/security/rule-form"

import {
  FirewallLogReadings,
  type FirewallCounts,
} from "@/components/network/firewall-log-readings"
import { firewallProduct } from "@/components/network/firewall-words"
import { InstallHandoff, usePackageKnown } from "@/components/install-handoff"
import { MissingThing } from "@/components/missing-thing"
import {
  FirewallAccessPanel,
  FirewallEnforcement,
  FirewallPreflightCheck,
} from "@/components/network/firewall-access"
import { FirewallHistoryPanel, FirewallPlanTray } from "@/components/network/firewall-changes"
import {
  admits,
  ruleEditHold,
  rulePath,
  type StagedChange,
} from "@/components/network/firewall-reading"
import { FIREWALL_LOG } from "@/components/security/host-logs"
import {
  HostLogSection,
  useAddressLineVerbs,
  useHostLog,
  useReadingPress,
} from "@/components/security/log-section"
import { useLensReadings, type LensReadingsState } from "@/components/logs/lens-readings"
import { SaveBarProvider } from "@/components/settings/save-bar"
import { Segments } from "@/components/segments"
import { settingStatus } from "@/components/settings/setting-card"
import { useSaveBarEntry } from "@/components/settings/save-bar"
import { Status } from "@/components/status-dot"

import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type Verb } from "@/components/verbs"

type FirewallPane = "rules" | "activity" | "defaults"
const PANES: PaneStop<FirewallPane>[] = [
  { key: "rules", label: "Rules", icon: <Shield /> },
  { key: "activity", label: "Activity", icon: <Logs /> },
  { key: "defaults", label: "Defaults", icon: <SettingsSliders /> },
]

type PanelProps = {
  /** A rule a link into the page asked for, from the ports page's hand-offs. */
  handoff?: RuleHandoff
  status: FirewallStatus | undefined
  loading: boolean
  error: Error | undefined
  lastSuccess?: number
  refresh: () => void
}

/**
 * What may reach this machine, and the controls that change it.
 *
 * The identity line names the backend and enforcement state. On a phone Rules keeps the
 * access checks and every warning. Activity holds the history and log. Defaults keeps its
 * drafts mounted across pane changes. On a desktop the log opens the page after the identity,
 * as two lines that narrow the log (`firewall-log-readings.tsx`); the ways in a change may never
 * take away; the rules in the order the firewall reads them; the defaults they fall through to, as
 * one settings section whose edits are staged and saved together by the page's one save bar; how
 * the host is filtered; what was changed from here; and the firewall's own log.
 *
 * Seven tiles stood under a picture of the inbound path (gone in 0.9.22, #721:
 * the Rules table says the same ports in the order they are read). The rule
 * count is the identity's allow and deny; the three defaults are the
 * Defaults section; and the three counts from the log are its two lines.
 * The defaults were four selects in a column beside the rules, each sending
 * its change the moment it was picked.
 *
 * A firewall that is not logging has no log, and the section says so and
 * points at the control that changes it rather than drawing an empty pane.
 */
export function FirewallPanel(props: PanelProps) {
  const phone = useBelow("md")
  const [staged, setStaged] = useState<StagedChange[]>([])
  const tab = useSearchParams().get("tab")
  const pane = PANES.find((stop) => stop.key === tab)?.key ?? "rules"
  const scroll = useRef<HTMLDivElement>(null)
  const show = (next: FirewallPane) => {
    if (!phone) return
    const url = new URL(window.location.href)
    if (next === "rules") url.searchParams.delete("tab")
    else url.searchParams.set("tab", next)
    window.history.replaceState(null, "", url)
    scroll.current?.scrollTo(0, 0)
  }
  return (
    <SaveBarProvider
      guard="page"
      guardEdits={staged.length ? ["staged firewall rules"] : undefined}
    >
      <FirewallWorkspace
        {...props}
        pane={phone ? pane : undefined}
        show={show}
        scroll={scroll}
        staged={staged}
        setStaged={setStaged}
      />
    </SaveBarProvider>
  )
}

/**
 * What stands under the page's name. On a phone it is the pane the switcher picks, which scrolls
 * alone; from `md` it has no box and its parts are the page's own. The switcher is drawn from the
 * first paint, before the firewall is read, so nothing under it moves when the read lands.
 */
function FirewallPanes({
  pane = "rules",
  show,
  scroll,
  children,
}: {
  pane?: FirewallPane
  /** Left out where there is one thing to say and no panes to pick from. */
  show?: (next: FirewallPane) => void
  scroll: React.Ref<HTMLDivElement>
  children?: React.ReactNode
}) {
  return (
    <>
      <div
        ref={scroll}
        data-slot="firewall-panes"
        className="flex min-h-0 flex-1 flex-col gap-6 max-md:-mx-(--page-inset) max-md:scroll-pb-(--stack-clearance) max-md:overflow-y-auto max-md:px-(--page-inset) max-md:pt-1 max-md:pb-[max(1.5rem,var(--stack-clearance))] md:contents max-md:[&>*]:shrink-0"
      >
        {children}
      </div>
      {show && (
        <PaneBar
          className="-mx-(--page-inset)"
          label="Firewall"
          until="md"
          active={pane}
          stops={PANES}
          onPick={show}
        />
      )}
    </>
  )
}

/** What limits the page below, each said once above the rules it is about. */
function FirewallNotices({ status }: { status: FirewallStatus }) {
  const readOnlyReason = status.capabilities?.readOnlyReason
  return (
    <>
      {readOnlyReason && (
        <Notice icon={LockClosed} title={`${status.backend} can be read here, not changed`}>
          {readOnlyReason}
        </Notice>
      )}
      {status.rulesFrom === "configured" && (
        <Notice title={`${status.backend} is not enforcing these rules`}>
          They are the rules it loads the moment it is switched on, read from its configuration.
          Rules are numbered, and can be edited or removed one by one, once it enforces them.
        </Notice>
      )}
      {status.backend === "nftables" && (
        <Notice title="The dashboard's own nftables table">
          Only table inet jd_firewall is managed here: it filters inbound traffic for both families,
          admits established connections, loopback, ICMP and your trusted addresses before its
          rules, and is restored at boot. Rules in any other table are never adopted or changed.
        </Notice>
      )}
    </>
  )
}

function FirewallWorkspace({
  status,
  loading,
  error,
  lastSuccess,
  refresh,
  handoff,
  pane,
  show,
  scroll,
  staged,
  setStaged,
}: PanelProps & {
  pane?: FirewallPane
  show: (next: FirewallPane) => void
  scroll: React.Ref<HTMLDivElement>
  staged: StagedChange[]
  setStaged: (next: StagedChange[]) => void
}) {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm()
  const [editing, setEditing] = useSessionState<FirewallRule | null>(
    "security.firewall.editing",
    null,
  )
  // A handoff reserves `action` for the rule the editor should propose.
  const [filters, setFilters] = useFilterHistory("security.firewall.filters.v2", {
    q: "",
    ruleAction: "",
  })
  const showRules = !pane || pane === "rules"
  const showActivity = !pane || pane === "activity"
  const admin = can("system.admin")
  // Switching the firewall off, a default, a reset, a removal and a plan are
  // the server's destructive routes: an administrator's account without that
  // capability is refused them, so it is not offered them.
  const mayDestroy = can("destructive")
  const [handoffEdit, setHandoffEdit] = useState(handoff?.edit)

  // ufw and firewalld both say "off" in words; iptables says nothing, and its
  // LOG rules are the operator's own, so only a firewall that says so is
  // treated as not logging.
  const silent = Boolean(status?.logging) && loggingLevel(status?.logging) === "off"
  const firewallLog = useHostLog(FIREWALL_LOG, Boolean(status?.available) && !silent)
  const readings = useLensReadings(firewallLog.data?.id ?? "", FIREWALL_LENS, {
    forcedLens: "firewall",
    enabled: Boolean(firewallLog.data) && Boolean(status?.available) && !silent,
  })
  const [ask, press] = useReadingPress()
  // A drop is already the firewall's answer to the address on it, and an
  // allowed or audited connection may be the operator's own; a rate limit
  // is the one line where a deny is the next step. An outbound packet's
  // source is this host, so it gets no verbs at all.
  const lineVerbs = useAddressLineVerbs({
    comment: "blocked from the firewall log",
    onBlocked: refresh,
    blockOn: RATE_LIMITED,
    remote: arrived,
  })

  // ufw prints every rule twice on a dual-stack host and distinguishes the
  // pair only by a "(v6)" suffix. Folding the duplicate away is what keeps
  // eight rules from reading as sixteen.
  const rules = useMemo(() => (status?.rules ?? []).filter((r) => !r.ipv6), [status?.rules])
  // Controls are keyed off what the backend says it can do rather than off its
  // name, so adding a fourth firewall does not mean revisiting this file.
  const caps = status?.capabilities ?? {
    editable: false,
    toggle: false,
    defaultPolicy: false,
    logging: false,
    reset: false,
    profiles: false,
  }
  const writable = admin && Boolean(status?.available) && caps.editable
  // The rule is looked up by number and opened only while it still names the
  // port the link was about: ufw renumbers on every delete, and the form
  // would otherwise replace whichever rule took the number since.
  const handoffRule =
    handoffEdit && writable
      ? rules.find(
          (r) => r.number === handoffEdit.number && r.port === handoffEdit.port && !ruleEditHold(r),
        )
      : undefined

  // The page has no way back, so nothing else would share a row above the
  // line: a row of its own for the shortcuts' `?` set Firewall's header 50px
  // lower than its sibling pages'. The `?` closes the identity line instead,
  // after the `⋯` (`help` below).
  const header = <PageContext title="Firewall" />
  // A touch screen has no keyboard for the shortcuts, so it is never drawn there.
  const help = (
    <span className="flex max-sm:hidden pointer-coarse:hidden">
      <WorkspaceHelp compact />
    </span>
  )
  const refreshVerb: Verb = {
    key: "refresh",
    label: "Refresh",
    icon: RefreshClockwise,
    run: refresh,
  }

  if (!status) {
    const failed = Boolean(error) && !loading
    return (
      <>
        {header}
        <IdentityHeader
          label="About the firewall"
          loading={!failed}
          fallback={FirewallCheck}
          title="Firewall"
          state={
            failed ? (
              <Status tone="danger" label="Not read" />
            ) : (
              <span className="text-xs font-medium">
                <TextShimmer>Reading the firewall…</TextShimmer>
              </span>
            )
          }
          facts={failed ? <Fact>The firewall could not be read.</Fact> : undefined}
          menu={
            <>
              <VerbMenu verbs={[refreshVerb]} label="Firewall actions" />
              {/* The `?`'s place, held until the workspace that draws it is
                  up, so the `⋯` does not move when the firewall is read. */}
              <span aria-hidden className="size-6 shrink-0 max-sm:hidden pointer-coarse:hidden" />
            </>
          }
        />
        <FirewallPanes pane={pane} show={show} scroll={scroll}>
          {failed && error && <ErrorState error={error} onRetry={refresh} />}
        </FirewallPanes>
      </>
    )
  }
  if (!status.available) {
    return (
      <>
        {header}
        <StaleNotice
          error={error}
          refresh={refresh}
          lastSuccess={lastSuccess}
          reading="firewall state"
        />
        <FirewallPanes scroll={scroll}>
          <FirewallMissing reason={status.error} onInstalled={refresh} />
        </FirewallPanes>
      </>
    )
  }

  const hidden = status.rules.length - rules.length
  const allows = rules.filter(admits).length
  const dangerous = rules.filter((r) => r.danger).length
  const inbound = policyLabel(status.policy?.incoming, status.defaultPolicy)

  const reset = () =>
    confirm({
      title:
        status.backend === "firewalld"
          ? `Reload zone ${status.zone ?? ""}'s shipped settings`
          : "Reset the firewall",
      confirmLabel: "Reset",
      description: (
        <div className="space-y-3">
          <p className="text-destructive">
            {status.backend === "firewalld"
              ? `Every change made to zone ${status.zone ?? ""} is replaced by the definition firewalld ships for it. Zones firewalld does not ship have nothing to reload.`
              : `Every rule is removed and ${status.backend} is disabled. The host is left unfiltered until you configure it again.`}
          </p>
          <FirewallPreflightCheck change={{ op: "reset" }} />
        </div>
      ),
      action: async (c) => {
        await post("/firewall/reset", {}, { confirm: c })
        refresh()
      },
    })
  const toggle = (enabled: boolean) =>
    confirm({
      title: enabled ? "Enable firewall" : "Disable firewall",
      confirmLabel: enabled ? "Enable" : "Disable",
      tone: enabled ? "command" : undefined,
      description: (
        <div className="space-y-3">
          {enabled ? (
            <p className="text-destructive">
              {status.backend} applies its default policy immediately. The server checks first that
              your connection, SSH and public ingress stay admitted, and puts the firewall back if
              the enforced rules say otherwise.
            </p>
          ) : (
            <p className="text-destructive">
              Every rule stops being enforced and the host is left unfiltered.
            </p>
          )}
          <FirewallPreflightCheck change={{ op: enabled ? "enable" : "disable" }} />
        </div>
      ),
      action: async (c) => {
        await post("/firewall/enabled", { enabled }, { confirm: c })
        refresh()
      },
    })
  // Turning it on or off is a verb in the menu, worded for what it does; the
  // line's state already says which it is. It was a bare switch beside the
  // page's command, the one identity line that had one.
  const verbs: Verb[] = [
    refreshVerb,
    ...(writable && caps.toggle && mayDestroy
      ? [
          status.enabled
            ? {
                key: "disable",
                label: "Disable",
                icon: ShieldOff,
                run: () => toggle(false),
                danger: true,
              }
            : { key: "enable", label: "Enable", icon: Shield, run: () => toggle(true) },
        ]
      : []),
    ...(writable && caps.reset && mayDestroy
      ? [{ key: "reset", label: "Reset", icon: RotateCounterClockwise, run: reset, danger: true }]
      : []),
  ]
  // What the log says the rules did, as the lines under the identity. Not while
  // logging is off, when every figure would be a zero that means "not
  // recorded" rather than "nothing happened".
  const counts = silent ? undefined : firewallCounts(readings, firewallLog.error, press)

  return (
    <Workspace
      name="Firewall"
      openItems={false}
      refresh={refresh}
      escape={() => {
        if (!showRules || (!filters.q && !filters.ruleAction)) return false
        setFilters({ q: "", ruleAction: "" })
        return true
      }}
    >
      {header}
      <StaleNotice
        error={error}
        refresh={refresh}
        lastSuccess={lastSuccess}
        reading="firewall state"
      />

      {/* What the page is about, laid out as a project's header: the backend
          by its own name on netfilter's mark, whether it is enforcing beside the
          name, whether it can be told anything from here and, on firewalld,
          the zone its rules are held in. The switch that decides whether it
          enforces sits before the page's command, beside the fact it
          changes. */}
      <IdentityHeader
        label="About the firewall"
        mark={firewallProduct(status.backend)}
        fallback={FirewallCheck}
        title={status.backend}
        state={
          <Status
            id="firewall-enabled"
            // A link to the switch lands here and takes the focus.
            className="rounded-sm focus-ring"
            verdict={status.enabled ? "ok" : "warning"}
            label={status.enabled ? "Active" : "Inactive"}
          />
        }
        facts={
          <>
            {/* The danger leads, so a phone's one line keeps it. */}
            {dangerous > 0 && (
              <Fact className="numeric text-destructive">
                {dangerous} open{dangerous === 1 ? "s" : ""} a sensitive port to everyone
              </Fact>
            )}
            <Fact className="numeric">
              {allows} allow · {rules.length - allows} deny
            </Fact>
            {status.zone && (
              <Fact>
                zone <span className="font-id text-foreground">{status.zone}</span>
              </Fact>
            )}
            <Fact>{caps.editable ? "managed from here" : "read only from here"}</Fact>
            {hidden > 0 && (
              <Fact className="numeric">
                {hidden} IPv6 twin{hidden === 1 ? "" : "s"} folded away
              </Fact>
            )}
          </>
        }
        command={
          <>
            {writable && (
              <AddRuleDialog
                onDone={refresh}
                hasProfiles={caps.profiles}
                arrival={handoff?.add}
                onStage={
                  mayDestroy
                    ? (rule, label) => {
                        setStaged([...staged, { op: "add", rule, label }])
                        show("rules")
                      }
                    : undefined
                }
              />
            )}
          </>
        }
        menu={
          <>
            <VerbMenu verbs={verbs} label="Firewall actions" />
            {help}
          </>
        }
      />

      <FirewallPanes pane={pane} show={show} scroll={scroll}>
        {/* What the rules did, before the rules themselves: absent while the
          firewall is not logging, when every figure would be a zero. */}
        {showActivity && counts && <FirewallLogReadings status={status} counts={counts} />}
        {pane === "rules" && !silent && firewallLog.error && (
          <StaleNotice
            error={firewallLog.error}
            refresh={firewallLog.refresh}
            lastSuccess={firewallLog.lastSuccess}
            reading="the firewall log"
          />
        )}

        <FirewallNotices status={status} />

        {/* The access read determines the space above all three sections.
          Its Hold must be their sibling, even when the panes share a page. */}
        <FirewallAccessPanel visible={showRules} />
        <div className={showRules ? "contents" : "hidden"}>
          {writable && mayDestroy && (
            <FirewallPlanTray
              staged={staged}
              onUnstage={(index) => setStaged(staged.filter((_, i) => i !== index))}
              onClear={() => setStaged([])}
              onApplied={refresh}
            />
          )}

          <FirewallRules
            status={status}
            rules={rules}
            inbound={inbound}
            query={filters.q}
            setQuery={(q) => setFilters({ ...filters, q })}
            action={filters.ruleAction}
            setAction={(ruleAction) => setFilters({ ...filters, ruleAction }, true)}
            admin={admin}
            writable={writable}
            mayDestroy={mayDestroy}
            staged={staged}
            onStage={(change) => setStaged([...staged, change])}
            onEdit={setEditing}
            onDelete={(rule) =>
              confirm({
                title: "Delete firewall rule",
                confirmLabel: "Delete",
                description: (
                  <div className="space-y-3">
                    <p className="font-mono text-xs wrap-anywhere">{rule.raw}</p>
                    {rule.id && (
                      <FirewallPreflightCheck change={{ op: "delete", ruleId: rule.id }} />
                    )}
                  </div>
                ),
                action: async (c) => {
                  await del(rulePath(rule), { confirm: c })
                  refresh()
                },
              })
            }
          />
        </div>
        <div className={!pane || pane === "defaults" ? "contents" : "hidden"}>
          <FirewallDefaults
            status={status}
            mayPolicy={writable && caps.defaultPolicy && mayDestroy}
            mayLog={writable && caps.logging}
            refresh={refresh}
          />
        </div>

        {showRules && <FirewallEnforcement status={status} />}
        {showActivity && admin && <FirewallHistoryPanel />}

        {showActivity && (
          <HostLogSection
            title="Firewall log"
            log={firewallLog}
            storageKey="security.firewall.log"
            ask={ask}
            readings={readings}
            instead={
              silent && (
                <EmptyState
                  icon={Logs}
                  title={`${status.backend} is not logging`}
                  description={`A refused connection leaves no record while logging is off, so there is nothing here to read. ${
                    writable && caps.logging
                      ? "Set a level under Defaults — low records every blocked packet and every rate limit."
                      : caps.editable && caps.logging
                        ? "An administrator can set a level under Defaults on this page."
                        : `It cannot be set from here; on the host, ${LOGGING_COMMAND[status.backend] ?? `${status.backend}'s own logging setting`} turns it on.`
                  }`}
                  action={
                    writable &&
                    caps.logging && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          show("defaults")
                          requestAnimationFrame(pointAtLogging)
                        }}
                      >
                        Choose a logging level
                      </Button>
                    )
                  }
                />
              )
            }
            lineVerbs={lineVerbs}
          />
        )}
      </FirewallPanes>

      {dialog}
      {handoffEdit && writable && !handoffRule && (
        <Notice
          tone="warning"
          icon={Warning}
          title={`Rule ${handoffEdit.number} cannot be edited for port ${handoffEdit.port}`}
        >
          <p>The rule changed or the editor cannot preserve its scope, so nothing was opened.</p>
          <Button
            variant="outline"
            size="xs"
            className="mt-2"
            onClick={() => setHandoffEdit(undefined)}
          >
            Dismiss
          </Button>
        </Notice>
      )}
      {handoffRule && handoffEdit && (
        <EditRuleDialog
          rule={handoffRule}
          open
          arrival={handoffEdit.fields}
          onOpenChange={(o) => {
            if (o) return
            setHandoffEdit(undefined)
            forgetSessionState("security.firewall.rule.")
          }}
          onDone={refresh}
          hasProfiles={caps.profiles}
        />
      )}
      {editing && writable && !ruleEditHold(editing) && !handoffRule && (
        <EditRuleDialog
          rule={editing}
          open
          onOpenChange={(o) => {
            if (o) return
            setEditing(null)
            forgetSessionState("security.firewall.rule.")
          }}
          onDone={refresh}
          hasProfiles={caps.profiles}
        />
      )}
    </Workspace>
  )
}

const FIREWALL_LENS = lensFor("firewall")

/** The lines a deny answers: a connection a limit rule turned away. */
const RATE_LIMITED = ["limit"]

/** A packet that arrived: ufw, firewalld and iptables all write `IN=` empty for one this host sent. */
function arrived(line: LogLine) {
  return /\bIN=\S/.test(line.text)
}

/** How each backend is told to log, for a reader this page cannot set it for. */
const LOGGING_COMMAND: Record<string, string> = {
  ufw: "ufw logging low",
  firewalld: "firewall-cmd --set-log-denied=all",
}

/** The logging control's id, which the log section's empty state brings into view. */
const LOGGING_CONTROL = "firewall-logging-level"

function pointAtLogging() {
  const group = document.getElementById(LOGGING_CONTROL)
  group?.scrollIntoView({ block: "center" })
  // The group is not a stop of its own: the level in force is.
  const level =
    group?.querySelector<HTMLElement>('[data-state="on"]') ?? group?.querySelector("button")
  level?.focus({ preventScroll: true })
}

const POLICIES = ["deny", "allow", "reject"]
const LOG_LEVELS = ["off", "low", "medium", "high", "full"]
// firewalld distinguishes three levels, not five; offering ufw's ladder would
// let somebody pick "medium" and read back "full".
const FIREWALLD_LOG_LEVELS = ["off", "low", "full"]

/**
 * The firewall log's three counts over its window, as its two lines say
 * them: what was refused and from how many addresses, and what a rate limit
 * turned away. A press on either narrows the log to the lines it counts. A
 * log that could not be read has no figures, and says so in their place.
 */
function firewallCounts(
  readings: LensReadingsState,
  unread: Error | undefined,
  press: (reading: LensReading) => void,
): FirewallCounts | undefined {
  const tile = (id: string) => readings.tiles.find((t) => t.reading.id === id)
  const blocked = tile("blocked")
  const limited = tile("limited")
  if (unread || !blocked || !limited) return undefined
  return {
    blocked: blocked.figure?.value,
    sources: tile("sources")?.figure?.value,
    limited: limited.figure?.value,
    window: readings.window.short,
    onBlocked: () => press(blocked.reading),
    onLimited: () => press(limited.reading),
  }
}

type DefaultKey = "incoming" | "outgoing" | "routed" | "logging"

type DefaultRow = {
  key: DefaultKey
  label: string
  /** The control's accessible name. */
  name: string
  why: string
  options: string[]
  /** What is in force, as one of the options: ufw's line is not always one of the words offered. */
  current: string
  /** What a reader who cannot change it is told, where it is not one of the options. */
  word?: string
  editable: boolean
}

/**
 * What a connection meets when no rule matched it, and how much the firewall
 * writes down: one settings section under the rules it finishes. Each default
 * is a row, a name with its note behind the ⓘ and its few choices as
 * segments; an edit is staged, marked down the row's edge, and saved with the
 * rest by the page's one save bar.
 *
 * Saving sends what each row sent when it was a select that applied on
 * change: `POST /firewall/policy` a direction at a time and `POST
 * /firewall/logging`. An inbound default that turns traffic away is still
 * asked about first, with the server's own check of the ways in it must keep;
 * the bar's Save waits on that answer, and closing the dialog sends nothing.
 *
 * A reader who cannot change a default is shown it in words in the same
 * rows. The backend decides which rows there are: ufw has all four,
 * firewalld its zone's target and its log, and iptables' log is whatever its
 * own LOG rules write.
 */
function FirewallDefaults({
  status,
  mayPolicy,
  mayLog,
  refresh,
}: {
  status: FirewallStatus
  mayPolicy: boolean
  mayLog: boolean
  refresh: () => void
}) {
  const narrow = useBelow("sm")
  const [draft, setDraft] = useState<Partial<Record<DefaultKey, string>>>({})
  const [busy, setBusy] = useState(false)
  // The bar's Save waits on the confirmation: it resolves when the default was
  // applied, or when the reader closed the dialog without applying.
  const [review, setReview] = useState<ConfirmRequest | null>(null)
  const settle = useRef<((applied: boolean) => void) | undefined>(undefined)
  const answer = (applied: boolean) => {
    settle.current?.(applied)
    settle.current = undefined
  }

  const ufw = status.backend === "ufw"
  const among = (options: string[], value: string, fallback: string) =>
    options.includes(value) ? value : fallback
  const levels = status.backend === "firewalld" ? FIREWALLD_LOG_LEVELS : LOG_LEVELS
  const rows: DefaultRow[] = [
    {
      key: "incoming",
      label: "Inbound",
      name: "Inbound default",
      why: "A connection no rule matched.",
      options: POLICIES,
      current: among(POLICIES, policyLabel(status.policy?.incoming, status.defaultPolicy), "allow"),
      word: policyLabel(status.policy?.incoming, status.defaultPolicy),
      editable: mayPolicy,
    },
    ...(ufw || status.policy?.outgoing
      ? [
          {
            key: "outgoing" as const,
            label: "Outbound",
            name: "Outbound default",
            why: "What this host may reach.",
            options: POLICIES,
            current: among(POLICIES, policyLabel(status.policy?.outgoing), "allow"),
            word: policyLabel(status.policy?.outgoing),
            editable: mayPolicy && ufw,
          },
        ]
      : []),
    ...(ufw || status.policy?.routed
      ? [
          {
            key: "routed" as const,
            label: "Routed",
            name: "Routed default",
            why: "Traffic this host forwards between networks.",
            options: POLICIES,
            current: among(POLICIES, policyLabel(status.policy?.routed), "deny"),
            word: policyLabel(status.policy?.routed),
            editable: mayPolicy && ufw,
          },
        ]
      : []),
    {
      key: "logging",
      label: "Logging",
      name: "Logging level",
      why: "How much is written about what was dropped.",
      options: levels,
      current: among(levels, loggingLevel(status.logging), "off"),
      // iptables names no level: what it logs is whatever its LOG rules write.
      word: status.logging ? loggingLevel(status.logging) : "set by its own LOG rules",
      editable: mayLog,
    },
  ]
  const staged = rows.filter(
    (row) => row.editable && draft[row.key] !== undefined && draft[row.key] !== row.current,
  )
  const editable = rows.some((row) => row.editable)

  const forget = (key: DefaultKey) =>
    setDraft((held) => Object.fromEntries(Object.entries(held).filter(([k]) => k !== key)))
  const sendPolicy = (direction: string, policy: string, c?: string) =>
    post("/firewall/policy", { direction, policy }, c ? { confirm: c } : undefined)
  /** The inbound default that turns traffic away, asked about first as it always was. */
  const askInbound = (policy: string) =>
    new Promise<boolean>((resolve) => {
      settle.current = resolve
      setReview({
        title: policy === "reject" ? "Reject inbound by default" : "Deny inbound by default",
        confirmLabel: "Apply",
        description: (
          <div className="space-y-3">
            <p className="text-destructive">
              Everything not covered by an allow rule stops being reachable. The server refuses a
              default that would refuse your connection, SSH or public ingress where they are
              admitted now.
            </p>
            <FirewallPreflightCheck change={{ op: "policy", direction: "incoming", policy }} />
          </div>
        ),
        action: async (c) => {
          await sendPolicy("incoming", policy, c)
          forget("incoming")
          refresh()
          answer(true)
        },
      })
    })
  const save = async () => {
    setBusy(true)
    let everything = true
    try {
      // The one that can cost access goes first, behind its confirmation: a
      // reader who backs out of it has changed nothing.
      const inbound = staged.find((row) => row.key === "incoming")
      const risky = inbound && draft.incoming !== "allow"
      if (risky && !(await askInbound(draft.incoming!))) return false
      for (const row of staged) {
        const value = draft[row.key]!
        if (row.key === "incoming" && risky) continue
        try {
          if (row.key === "logging") {
            await post("/firewall/logging", { level: value })
            notify.success(`Logging set to ${value}`)
          } else {
            await sendPolicy(row.key, value)
            notify.success(`Default ${row.key} set to ${value}`)
          }
          forget(row.key)
        } catch (err) {
          everything = false
          notify.error("Not applied", err)
        }
      }
      refresh()
      return everything
    } finally {
      setBusy(false)
    }
  }
  const saveAll = useSaveBarEntry(
    editable,
    {
      name: "Defaults",
      dirty: staged.length > 0,
      changes: staged.length,
      saving: busy,
      invalid: false,
      applies: "immediately",
    },
    { save, discard: () => setDraft({}) },
  )

  return (
    <div className="min-w-0">
      {/* The page's width, as Rules above and the changes below it: as a
          settings column it stopped two-thirds across. The save bar is the
          settings pages' own. */}
      <form
        aria-label="Defaults"
        onSubmit={(event) => {
          event.preventDefault()
          void saveAll?.()
        }}
      >
        <button type="submit" hidden />
        <GroupSection
          title="Defaults"
          actions={settingStatus({ dirty: staged.length > 0 })}
          bodyClassName="px-5 py-2"
        >
          <div className="divide-y divide-hairline">
            {rows.map((row) => {
              const value = draft[row.key] ?? row.current
              const edited = row.editable && value !== row.current
              return (
                <div
                  key={row.key}
                  data-slot="firewall-default"
                  data-edited={edited || undefined}
                  // On a phone every control has the row's width: beside the name only
                  // the shortest name had room, so one row of four differed.
                  className="relative flex min-h-12 min-w-0 items-center justify-between gap-x-4 py-2 max-sm:has-[[role=radiogroup]]:flex-col max-sm:has-[[role=radiogroup]]:items-stretch"
                >
                  <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                    {row.label}
                    <Explain
                      layout="control"
                      label={`About the ${row.label.toLowerCase()} default`}
                    >
                      {row.why}
                    </Explain>
                  </span>
                  {row.editable ? (
                    <Segments
                      id={row.key === "logging" ? LOGGING_CONTROL : undefined}
                      label={row.name}
                      value={value}
                      options={row.options.map((option) => ({ value: option, label: option }))}
                      fill={narrow}
                      scrollable
                      onChange={(next) => setDraft((held) => ({ ...held, [row.key]: next }))}
                      disabled={busy}
                    />
                  ) : (
                    <span className="text-body font-medium" data-testid={`default-${row.key}`}>
                      {row.word}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </GroupSection>
      </form>
      <ConfirmDialog
        request={review}
        onOpenChange={(open) => {
          if (open) return
          setReview(null)
          answer(false)
        }}
      />
    </div>
  )
}

/**
 * No firewall answered. Where this server's package manager carries ufw it is
 * installed from here, as WireGuard and Tailscale are from the VPN page: it
 * goes in switched off, so nothing is filtered until the reader turns it on
 * behind the page's own check of the ways in. Elsewhere the page says what is
 * missing and why it matters.
 */
function FirewallMissing({ reason, onInstalled }: { reason?: string; onInstalled: () => void }) {
  const known = usePackageKnown("ufw")
  const description =
    reason ??
    "Neither ufw, firewalld nor iptables answered. Without one, every port anything on this machine opens is reachable from wherever the machine is."
  if (known === "known")
    return (
      <InstallHandoff
        pkg="ufw"
        products={["netfilter"]}
        icon={Shield}
        title="No firewall on this host"
        onInstalled={onInstalled}
        phases={false}
      >
        {`${description} ufw goes in switched off: nothing is filtered until you turn it on here.`}
      </InstallHandoff>
    )
  return (
    <MissingThing
      size="block"
      reason="not-installed"
      thing="netfilter"
      title="No firewall on this host"
    >
      {description}
    </MissingThing>
  )
}

/**
 * The default policy as a word. Prefer the structured field the write controls
 * also read, so a read-only backend and a writable one describe the same thing
 * the same way; fall back to the raw string ufw's verbose output carries.
 */
function policyLabel(structured: string | undefined, raw?: string) {
  return structured || raw || "—"
}

/**
 * The logging level as one of the words the control offers. ufw prints "on
 * (low)" or "off"; firewalld prints its own three — "unicast" is what its
 * "low" writes and "all" what anything higher does.
 */
function loggingLevel(logging: string | undefined) {
  if (!logging || logging.startsWith("off")) return "off"
  if (logging === "unicast") return "low"
  if (logging === "all" || logging === "broadcast" || logging === "multicast") return "full"
  const match = logging.match(/\(([^)]+)\)/)
  return match ? match[1] : "low"
}
