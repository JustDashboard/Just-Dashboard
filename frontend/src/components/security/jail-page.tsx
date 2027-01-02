"use client"

import { Suspense, useCallback, useEffect, useMemo, useState } from "react"
import Link from "@/components/link"
import { useParams, useSearchParams } from "next/navigation"
import { LockOpen, SettingsSliders, Shield, Slash } from "@/components/icons"
import { get, post } from "@/lib/api"
import { grouped, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { BanSummary, BlocksView, JailBan, JailBans, JailPolicy } from "@/lib/types"
import { decodeSegment } from "@/lib/route-params"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { Bone } from "@/components/bone"
import { Fact } from "@/components/fact-line"
import type { Finding } from "@/components/finding-list"
import { NeedsAttention } from "@/components/security/attention"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { HOLD_AT_MOST_MS, LoadingRows } from "@/components/loading"
import { ServiceLogs } from "@/components/logs/service-logs"
import { Page } from "@/components/page"
import { DetailHead } from "@/components/detail-frame"
import { Panel } from "@/components/panel"
import { Section } from "@/components/section"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu, type Verb } from "@/components/verbs"
import { BanDialog } from "@/components/security/ban-dialog"
import { covers } from "@/components/security/blocks"
import { FAIL2BAN_LOG } from "@/components/security/host-logs"
import {
  jailState,
  policyFindingTitle,
  readsNothing,
  watchWords,
  type Fail2banStatus,
} from "@/components/security/intrusion-model"
import {
  JailActionsList,
  JailMark,
  JailPolicyList,
  JailTuning,
  useJailRelease,
} from "@/components/security/jail-panel"
import { AddressLine, HOLD_ROW, HOLD_TABLE } from "@/components/security/line-list"
import { YOUR_ADDRESS } from "@/components/security/logins-reading"
import { useAddressLineVerbs, useHostLog } from "@/components/security/log-section"
import { useSecurity } from "@/components/security/security-context"
import {
  LogPaneWaiting,
  ReadingView,
  ViewBody,
  ViewHead,
  ViewInstead,
  WorkbenchView,
} from "@/components/security/view-frame"

const BACK_HREF = "/security/intrusion?tab=fail2ban"
const BACK = { href: BACK_HREF, label: "Intrusion" }

const OFFENCES = ["found", "ban", "increase", "restore_ban", "already_banned", "unban"]

const VIEWS = ["overview", "log"] as const
type View = (typeof VIEWS)[number]

/**
 * One jail, as a page of the container page's family: the way back to
 * Intrusion's fail2ban view, the jail's line (its state, what it reads,
 * who it holds; Ban as its command, Tune and Release all behind `⋯`), then
 * two views in the address: the Overview, which is what is wrong, who it
 * holds now with its policy (beside it when both fit), and what it does, and its
 * slice of fail2ban's log as a framed pane held to the window, on the column
 * every view shares (`view-frame.tsx`).
 *
 * It had the other jails in a rail beside it from `xl` and Alt+↑/↓ to walk
 * them, and two reading tiles over a list. A server has two to five jails and
 * the list is one press back; the rail went as the container page's did
 * (8 Dec 2026), and the tiles' figures are on the jail's line.
 */
export function JailPage() {
  return (
    <Page fill="workspace" under rise>
      <Suspense>
        <JailBody />
      </Suspense>
    </Page>
  )
}

function JailBody() {
  const params = useParams<{ jail: string }>()
  const name = decodeSegment(params.jail)
  const { can } = useAuth()
  const admin = can("system.admin")
  const { exposure, exposureError } = useSecurity()
  const client = exposure?.client

  const status = usePoll<Fail2banStatus>((signal) => get("/fail2ban/", undefined, signal), 20_000)
  const blocks = usePoll<BlocksView>((signal) => get("/security/blocks", undefined, signal), 30_000)
  const jail = status.data?.jails.find((candidate) => candidate.name === name)
  const present = Boolean(jail)
  const policy = usePoll<JailPolicy>(
    (signal) => get(`/fail2ban/${encodeURIComponent(name)}/policy`, undefined, signal),
    0,
    [name],
    { enabled: present },
  )
  const bans = usePoll<JailBans>(
    (signal) => get(`/fail2ban/${encodeURIComponent(name)}/bans`, undefined, signal),
    20_000,
    [name],
    { enabled: present },
  )
  const offenders = usePoll<BanSummary>(
    (signal) => get("/fail2ban/offenders", { top: 100 }, signal),
    120_000,
    [],
    { enabled: present },
  )
  const log = useHostLog(FAIL2BAN_LOG, Boolean(status.data?.available))

  // The Overview waits as one block until what decides what needs attention
  // has answered: the status, the policy and the reader's own address. The
  // findings stand over every section, and drawn before them they moved the
  // whole page down as they landed. After them only the bans are out, and
  // they wait as the table they will be. As any hold does, it lets go a
  // while after the status (HOLD_AT_MOST_MS): the policy is ten
  // fail2ban-client calls, and a slow one must not keep the bans behind it.
  const answered =
    Boolean(policy.data || policy.error) && (exposure !== undefined || exposureError !== undefined)
  // Counted from the jail's arrival in the status, not the status's: behind
  // "not running" or a jail not there yet, it ran out unseen, and the jail
  // arriving drew the Overview before its policy.
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!present || answered) return
    const timer = setTimeout(() => setWaited(true), HOLD_AT_MOST_MS)
    return () => clearTimeout(timer)
  }, [present, answered])
  const settled = Boolean(status.data) && (answered || waited)
  // What it does is the policy's: a policy that could not be read says so
  // under Policy, and a head with nothing under it is not drawn.
  const actions = !(policy.error && !policy.data) && !policy.data?.error

  const view = useView()
  const [tab, setTab] = view

  const changed = () => {
    status.refresh()
    blocks.refresh()
    bans.refresh()
  }
  const [banning, setBanning] = useState(false)
  const [tuning, setTuning] = useState(false)
  const release = useJailRelease(changed, () => jail?.currentlyBanned ?? 0)

  const verbs: Verb[] = [
    {
      key: "ban",
      label: "Ban an address",
      short: "Ban",
      icon: Slash,
      inline: true,
      run: () => setBanning(true),
    },
    { key: "tune", label: "Tune", icon: SettingsSliders, run: () => setTuning(true) },
    {
      key: "release",
      label: "Release all",
      icon: LockOpen,
      disabled: release.busy || !jail || jail.currentlyBanned === 0,
      run: () => release.releaseAll(name),
    },
  ]
  const line = admin && jail ? IdentityVerbs({ verbs, name }) : {}
  const gone = Boolean(status.data && !jail)
  const watch = jail ? watchWords(jail) : undefined
  const state = jail ? jailState(jail) : undefined

  return (
    <>
      <ViewHead>
        <DetailHead back={BACK} title={name}>
          {!(status.error && !status.data) && !gone && (
            <IdentityHeader
              label={`About ${name}`}
              slot="jail-identity"
              loading={!jail}
              logo={<JailMark name={name} />}
              title={name}
              state={jail ? <Status tone={state!.tone} label={state!.word} /> : true}
              facts={
                jail && watch ? (
                  <>
                    <Fact mono className="truncate">
                      {watch.journal ? `journal ${watch.text}` : watch.text}
                    </Fact>
                    {jail.currentlyFailed > 0 && (
                      <Fact className="numeric">{jail.currentlyFailed} failing now</Fact>
                    )}
                  </>
                ) : (
                  <TextShimmer>{`Reading ${name}…`}</TextShimmer>
                )
              }
              command={jail ? line.command : admin ? true : undefined}
              menu={
                jail ? (
                  line.menu
                ) : admin ? (
                  <Skeleton className="size-(--control-compact) rounded-full max-sm:size-8" />
                ) : undefined
              }
            />
          )}
        </DetailHead>
      </ViewHead>

      {status.error && !status.data ? (
        <ViewInstead>
          <ErrorState error={status.error} onRetry={status.refresh} retryable />
        </ViewInstead>
      ) : gone ? (
        <ViewInstead>
          <EmptyState
            icon={Slash}
            title={
              status.data?.running
                ? `fail2ban has no jail named ${name}`
                : "fail2ban is not running"
            }
            description={
              status.data?.running
                ? "It may have been disabled since this link was made."
                : "A jail is read from the running server."
            }
            action={
              <Button size="sm" variant="outline" asChild>
                <Link href={BACK_HREF}>Intrusion</Link>
              </Button>
            }
          />
        </ViewInstead>
      ) : (
        <ViewBody>
          <Tabs pageViews value={tab} onValueChange={setTab} className="min-h-0 flex-1">
            <ViewTabList
              label={`Views of ${name}`}
              views={[
                { key: "overview", label: "Overview" },
                { key: "log", label: "Log" },
              ]}
              value={tab}
            />
            <ReadingView value="overview" open={tab === "overview"} className="@container/jail">
              {settled ? (
                <>
                  <JailFindings jail={jail} policy={policy.data} client={client} />
                  {/* The 3fr table needs 42rem to keep Since, Banned and the
                    address mark. Measure the space left after both lists. */}
                  <div className="grid min-w-0 items-start gap-x-6 gap-y-8 @6xl/jail:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                    <BannedNow
                      name={name}
                      bans={bans}
                      total={jail!.currentlyBanned}
                      offenders={offenders.data}
                      client={client}
                      admin={admin}
                      onChanged={changed}
                    />
                    <Section
                      title="Policy"
                      actions={
                        admin && jail ? (
                          // Held to the title's 20px line on every pointer (24px
                          // less 8, 32px on a touch screen less 12), so this head's
                          // rule meets the one beside it.
                          <Button
                            size="xs"
                            variant="outline"
                            className="-my-1 pointer-coarse:-my-1.5"
                            onClick={() => setTuning(true)}
                          >
                            Tune
                          </Button>
                        ) : undefined
                      }
                    >
                      <JailPolicyList policy={policy} />
                    </Section>
                  </div>
                  {actions && (
                    <Section title="What it does">
                      <JailActionsList policy={policy} />
                    </Section>
                  )}
                </>
              ) : (
                <LoadingRows rows={8} label={`Reading ${name}`} />
              )}
            </ReadingView>
            <WorkbenchView value="log">
              {tab === "log" && <JailLog name={name} log={log} onChanged={changed} />}
            </WorkbenchView>
          </Tabs>
        </ViewBody>
      )}

      {release.dialog}
      <BanDialog
        open={banning}
        onOpenChange={setBanning}
        targets={[{ engine: "fail2ban", jail: name, banTime: jail?.banTime }]}
        blocks={blocks.data}
        onBanned={changed}
      />
      {tuning && (
        <JailTuning
          jail={name}
          clientIp={client}
          open
          onOpenChange={(open) => !open && setTuning(false)}
          onSaved={() => {
            changed()
            policy.refresh()
          }}
        />
      )}
    </>
  )
}

/** The view in the address: Overview bare, `?tab=log` for the log. */
function useView(): [View, (next: string) => void] {
  const requested = useSearchParams().get("tab")
  const asked: View = requested === "log" ? "log" : "overview"
  const [chosen, setChosen] = useState<View>(asked)
  const [seen, setSeen] = useState(requested)
  if (requested !== seen) {
    setSeen(requested)
    setChosen(asked)
  }
  const set = useCallback((next: string) => {
    const view: View = (VIEWS as readonly string[]).includes(next) ? (next as View) : "overview"
    setChosen(view)
    const url = new URL(window.location.href)
    if (view === "overview") url.searchParams.delete("tab")
    else url.searchParams.set("tab", view)
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  }, [])
  return [chosen, set]
}

/**
 * What is wrong with this jail, each with what to do: a log it reads that is
 * not on this host, a journal match blind to sshd-session, a jail fail2ban
 * would not report on, the reader's own address held, and the policy's own
 * findings (a ban that lands on a port sshd no longer listens on, a value a
 * restart would change). Nothing for the expected state.
 */
function JailFindings({
  jail,
  policy,
  client,
}: {
  jail?: Fail2banStatus["jails"][number]
  policy?: JailPolicy
  client?: string
}) {
  if (!jail) return null
  const found: Finding[] = []
  if (client && jail.bannedIps.some((ip) => covers(ip, client)))
    found.push({
      id: "own",
      level: "critical",
      title: "Your address is banned here",
      detail: `${client} is held by this jail.`,
    })
  if (readsNothing(jail))
    found.push({
      id: "missing",
      level: "critical",
      title: "It reads nothing",
      detail: `${jail.missing!.join(", ")} is not on this host, so it bans nobody.`,
    })
  if (jail.missesSessions)
    found.push({
      id: "sessions",
      level: "warning",
      title: "It misses sshd-session",
      detail: "This OpenSSH logs failed logins as sshd-session, which its match leaves out.",
    })
  if (jail.error)
    found.push({
      id: "error",
      level: "warning",
      title: "fail2ban would not report on it",
      detail: jail.error,
    })
  for (const [i, finding] of (policy?.findings ?? []).entries())
    found.push({
      id: `policy-${i}`,
      level: finding.level,
      title: policyFindingTitle(finding, policy?.values),
      detail: finding.text,
    })
  if (found.length === 0) return null
  // The worst first: a ban that stops nothing outranks a value a restart changes.
  const rank = { critical: 0, warning: 1, notice: 2 } as const
  found.sort((a, b) => rank[a.level] - rank[b.level])
  return <NeedsAttention findings={found} emphasize={false} />
}

/**
 * Who the jail holds now, with when each ban began and ends
 * (`banip --with-time`), and how many times the record has seen it banned.
 * A ban the jail holds past the list's cap is counted, not listed.
 */
function BannedNow({
  name,
  bans,
  total,
  offenders,
  client,
  admin,
  onChanged,
}: {
  name: string
  bans: { data?: JailBans; error?: Error; loading: boolean; refresh: () => void }
  /** How many the jail holds, as fail2ban's status says: the rows the list waits on. */
  total: number
  offenders?: BanSummary
  client?: string
  admin: boolean
  onChanged: () => void
}) {
  const [busy, setBusy] = useState<string>()
  const times = useMemo(
    () => new Map((offenders?.offenders ?? []).map((offender) => [offender.ip, offender.bans])),
    [offenders],
  )
  const act = async (ip: string, path: string, body: unknown, done: string) => {
    setBusy(ip)
    try {
      await post(`/fail2ban/${encodeURIComponent(name)}/${path}`, body)
      notify.success(done)
      onChanged()
    } catch (err) {
      notify.error("Could not apply", err)
    } finally {
      setBusy(undefined)
    }
  }
  const list = bans.data?.bans ?? []
  const reading = bans.loading && !bans.data
  // While the list is read, the table it will be: as many rows as the status
  // says it holds, so the blocks under it stand where they will. To a
  // window's height of rows: past that they are out of sight.
  const held = reading ? Math.min(total, waitingRows()) : undefined
  return (
    <Section title="Banned now" count={total}>
      {bans.error && !bans.data ? (
        <ErrorState error={bans.error} onRetry={bans.refresh} retryable />
      ) : (reading ? held === 0 : list.length === 0) ? (
        <EmptyNote>Nobody is banned right now.</EmptyNote>
      ) : (
        <div className="@container/banned flex min-w-0 flex-col gap-3">
          <Panel framed>
            <Table
              containerClassName="@container/holds"
              className={HOLD_TABLE}
              aria-label="Banned addresses"
              aria-busy={reading || undefined}
            >
              <TableHeader className="@max-3xs/holds:sr-only">
                <TableRow>
                  <TableHead className="pl-5">Address</TableHead>
                  <TableHead className="hidden @2xl/banned:table-cell">Since</TableHead>
                  <TableHead>Until</TableHead>
                  <TableHead className="hidden text-right @2xl/banned:table-cell">Banned</TableHead>
                  <TableHead className="pr-5">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="@max-3xs/holds:block">
                {reading &&
                  Array.from({ length: held ?? 0 }, (_, index) => (
                    <BanRow key={index} mine={false} verbs={admin ? WAITING_VERBS : []} />
                  ))}
                {!reading &&
                  list.map((ban) => (
                    <BanRow
                      key={ban.ip}
                      ban={ban}
                      times={times.get(ban.ip)}
                      mine={Boolean(client && covers(ban.ip, client))}
                      verbs={
                        admin
                          ? [
                              {
                                key: "unban",
                                label: "Release",
                                icon: LockOpen,
                                disabled: busy === ban.ip,
                                run: () =>
                                  void act(ban.ip, "unban", { ip: ban.ip }, `${ban.ip} released`),
                              },
                              {
                                key: "ignore",
                                label: "Never ban",
                                icon: Shield,
                                disabled: busy === ban.ip,
                                run: () =>
                                  void act(
                                    ban.ip,
                                    "ignore",
                                    { ip: ban.ip, add: true },
                                    `${ban.ip} is never banned by ${name}`,
                                  ),
                              },
                            ]
                          : []
                      }
                    />
                  ))}
              </TableBody>
            </Table>
          </Panel>
          {!reading && bans.data?.capped && (
            <span className="numeric text-hint text-muted-foreground">
              {list.length.toLocaleString()} of {total.toLocaleString()} listed
            </span>
          )}
        </div>
      )}
    </Section>
  )
}

/**
 * The most rows a jail's bans wait on: a window's height of the desk form's
 * 41px rows, which is more than enough of a phone's 61px ones.
 */
function waitingRows() {
  return typeof window === "undefined" ? 12 : Math.max(12, Math.ceil(window.innerHeight / 40))
}

/** The menu a waiting row holds, unseen, so it is as tall as the row that lands. */
const WAITING_VERBS: Verb[] = [
  { key: "unban", label: "Release", icon: LockOpen, disabled: true, run: () => {} },
]

/**
 * A ban the jail holds, or without one the row a ban will be while the list
 * is read: a bone for the address and every other cell its height and no
 * more, the menu there but unseen.
 */
function BanRow({
  ban,
  times,
  mine,
  verbs,
}: {
  ban?: JailBan
  times?: number
  mine: boolean
  verbs: Verb[]
}) {
  const until = !ban
    ? "\u00a0"
    : ban.permanent
      ? "for good"
      : ban.until
        ? relativeTime(ban.until)
        : "—"
  const since = ban?.since ? relativeTime(ban.since) : undefined
  return (
    <TableRow className={HOLD_ROW} data-slot={ban ? "ban-row" : "ban-row-waiting"}>
      {/* A phone's column holds the address and no more: there the mark for
          the reader's own address leads a second line, which says when it was
          banned (that column is a desk's). At large type allow this line
          to wrap so the mark and the time both remain visible. */}
      <TableCell className="w-[55%] max-w-0 py-2.5 pl-5 @2xl/banned:w-[40%]">
        <span className="flex min-h-[1lh] min-w-0 flex-wrap items-center gap-x-2">
          {ban ? <AddressLine value={ban.ip} /> : <Bone className="w-28" />}
          {mine && (
            <Tag tone="danger" className="hidden shrink-0 @2xl/banned:inline-flex">
              {YOUR_ADDRESS}
            </Tag>
          )}
        </span>
        <span className="block truncate text-hint text-muted-foreground @2xl/banned:hidden">
          {mine && <span className="text-destructive">{YOUR_ADDRESS} · </span>}
          {since ? `banned ${since}` : "\u00a0"}
        </span>
      </TableCell>
      <TableCell className="numeric hidden py-2.5 whitespace-nowrap text-muted-foreground @2xl/banned:table-cell">
        {ban ? (since ?? "—") : "\u00a0"}
      </TableCell>
      <TableCell className="numeric w-full py-2.5 whitespace-nowrap text-muted-foreground @3xs/holds:@max-md/holds:w-auto @3xs/holds:@max-md/holds:text-balance @3xs/holds:@max-md/holds:whitespace-normal @2xl/banned:w-auto">
        {ban?.until && !ban.permanent && (
          <span aria-hidden className="hidden @max-3xs/holds:inline">
            Ends{" "}
          </span>
        )}
        {until}
      </TableCell>
      <TableCell className="numeric hidden py-2.5 text-right text-muted-foreground @2xl/banned:table-cell">
        {!ban ? "\u00a0" : times ? `${grouped(times)}×` : "—"}
      </TableCell>
      <TableCell className={cn("py-2 pr-5 text-right", !ban && "[&>*]:invisible")}>
        {verbs.length > 0 && (
          <VerbMenu verbs={verbs} label={ban ? `Actions for ${ban.ip}` : "Actions"} />
        )}
      </TableCell>
    </TableRow>
  )
}

/** fail2ban's log narrowed to this jail, as a framed pane on the page's column. */
function JailLog({
  name,
  log,
  onChanged,
}: {
  name: string
  log: ReturnType<typeof useHostLog>
  onChanged: () => void
}) {
  const lineVerbs = useAddressLineVerbs({
    comment: `blocked from the ${name} jail's log`,
    onBlocked: onChanged,
    blockOn: OFFENCES,
  })
  const sources = useMemo(() => (log.data ? [log.data] : []), [log.data])
  // Narrowed to the jail each time the Log view opens (the pane mounts with
  // it): this page's log is the jail's. The reader can widen it while there.
  const ask = useMemo(() => ({ key: `jail-${name}`, fields: { jail: [name] } }), [name])
  if (log.error && !log.data)
    return (
      <div className="max-sm:px-5">
        <ErrorState error={log.error} onRetry={log.refresh} retryable />
      </div>
    )
  if (sources.length === 0) return <LogPaneWaiting label={`Reading the ${name} jail's log`} />
  return (
    <ServiceLogs
      sources={sources}
      storageKey={`security.jail.${name}.log`}
      lineVerbs={lineVerbs}
      ask={ask}
      size="fill"
      className="min-h-0 flex-1"
    />
  )
}
