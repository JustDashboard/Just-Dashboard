"use client"

import { INLINE_LINK } from "@/components/inline-link"
import { Suspense, useEffect, useMemo, useState } from "react"
import Link from "@/components/link"
import { RefreshClockwise } from "@/components/icons"
import { ApiError, errorMessage, get, post } from "@/lib/api"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { CertbotState, ProxyAlerts, SiteTrafficSummary, UpstreamReport } from "@/lib/types"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useSettled } from "@/hooks/use-settled"
import { useAuth } from "@/hooks/use-auth"
import { Page, PageContext, PageState } from "@/components/page"
import { Fact } from "@/components/fact-line"
import { Status } from "@/components/status-dot"
import { ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Ago } from "@/components/ago"
import type { MenuVerb } from "@/components/verbs"
import { useProxy } from "@/components/proxy/proxy-context"
import {
  EngineExtras,
  EngineIdentity,
  EngineMenu,
  ModulesFact,
  useEngineCommands,
  usePackageInstall,
  useEngineUnit,
} from "@/components/proxy/engine"
import { useEngineControl } from "@/components/proxy/engine-control"
import { EngineFailure } from "@/components/proxy/engine-failure"
import { EngineSetup } from "@/components/proxy/engine-setup"
import { PARTICIPLE, engineRun } from "@/components/proxy/engine-lifecycle"
import { siteTitle } from "@/components/proxy/site-details"
import { isParked } from "@/components/proxy/site-order"
import {
  noAnswerLabel,
  oldestReading,
  reading,
  REFRESH_DEADLINE_MS,
  unanswered,
  type Answer,
  type Reading,
} from "@/components/proxy/freshness"
import { RecentChanges } from "@/components/proxy/activity"
import { foldDualStack, privateNetworksHint, tallyReach } from "@/components/proxy/ports"
import { portsHref } from "@/components/proxy/ports-list"
import { routeVerdict } from "@/components/proxy/site-backend"
import { certificateDigest } from "@/components/proxy/certificate-digest"
import { OverviewCertificates } from "@/components/proxy/overview-certificates"
import { OverviewLogs } from "@/components/proxy/overview-logs"
import { OverviewSites } from "@/components/proxy/overview-sites"
import { checkCanMove } from "@/components/proxy/site-card"

// Give a cached answer arriving in the same burst a chance to sort the
// first frame. A live network check can take several seconds.
const UPSTREAM_WAIT_MS = 150

/**
 * What a poll last answered, or nothing when its last read failed. A source
 * that failed is unknown, not what it said before: judged from a stale answer
 * or from none, the page read "all within limits" and "nothing configured"
 * about a host it could not see.
 */
function readable<T>(poll: PollState<Reading<T>>): Reading<T> | undefined {
  return poll.error ? undefined : poll.data
}

/** One of the engine line's facts about what it serves. */
type InventoryFact = {
  key: string
  href: string
  /** What stands before the words where there is room: how many a bad one is out of. */
  count?: string
  text?: string
  title?: string
  tone?: "warning" | "danger"
  error?: Error
}

/**
 * The proxy, in the order its reader asks about it: the engine on one line
 * (its mark, its name, its state, what wants action, one command and the
 * rest behind `⋯`), then the sites it answers for as cards, worst first,
 * then the certificates that run out soonest beside what was changed lately,
 * and at the foot what came through and what went wrong (`OverviewLogs`).
 *
 * It opened on a picture of the domains wired through the engine to their
 * applications, a chart of the hour and a band of three bars, with the sites
 * fourth. The operator asked for the picture and the band to go and for what
 * matters first, with a clear hierarchy (11 Dec 2026): the sites are what
 * the page is opened for, so they lead; the hour's chart and its ranking are
 * the Traffic page's, where they already stood.
 *
 * The four figures the first overview drew as tiles (sites, certificates,
 * streams, internet-facing ports) stay facts in the engine's line, each a
 * link to its page and each saying "couldn't read" with the reason when its
 * source failed.
 */
export default function ProxyOverviewPage() {
  const {
    status,
    updatedAt: statusAt,
    error: statusError,
    refresh: refreshStatus,
    reads: { vhosts, certs, streams, ports },
    configTest,
  } = useProxy()
  const { can } = useAuth()
  const admin = can("system.admin")
  const engine = useEngineUnit(status)
  // What is firing, for the Alerts link's count: the rules themselves are
  // their own page now, where they were a sheet over this one.
  const alerts = usePoll(
    (signal) => get<ProxyAlerts>("/proxy/alerts", undefined, signal),
    60_000,
    [],
    { enabled: admin },
  )

  const certbot = usePoll(
    (signal) => reading(get<CertbotState>("/certificates/certbot", undefined, signal)),
    300_000,
    [],
    { enabled: Boolean(status?.certbot) },
  )
  // Whether each route's upstream answers. The server checks at most every
  // fifteen seconds whoever asks; a host it cannot check answers 404 or 503,
  // and the routes then show no reading rather than a failure of their own.
  const upstreams = usePoll(
    (signal) => get<UpstreamReport>("/proxy/upstreams", undefined, signal),
    30_000,
    [],
    { enabled: Boolean(status?.nginx) },
  )
  // Each site's last hour, for its card: nginx's files and the Docker Caddy
  // ingress's routes. A reading beside the site rather than a finding: where
  // it fails the cards say no hour and nothing else. The server reads only
  // what each log gained since the last ask.
  const traffics = Boolean(status?.nginx || status?.ingressContainer)
  const traffic = usePoll(
    (signal) => get<SiteTrafficSummary>("/proxy/traffic", undefined, signal),
    30_000,
    [],
    { enabled: traffics },
  )
  const upstreamsPending = Boolean(status?.nginx) && !upstreams.data && !upstreams.error
  const firstCheck = useSettled(Boolean(status) && !upstreamsPending, UPSTREAM_WAIT_MS)
  // A deliberate refresh is the next opportunity to change the order. The
  // current reading's timestamp identifies when its replacement has landed.
  const [sortAfter, setSortAfter] = useState<number>()
  const [checking, setChecking] = useState(false)
  const checkUpstreams = async () => {
    setChecking(true)
    try {
      await post<UpstreamReport>("/proxy/upstreams/check")
      setSortAfter(upstreams.lastSuccess ?? 0)
      upstreams.refresh()
    } catch (err) {
      notify.error("Couldn't check the upstreams", err)
    } finally {
      setChecking(false)
    }
  }
  // A reload or a service verb changes what the engine line, the status and
  // the sites say, and runs a config test; each reads them again once it lands.
  const refreshAll = () => {
    refreshStatus()
    engine.refresh()
    vhosts.refresh()
    configTest.refreshLast()
  }
  const control = useEngineControl({ status, unit: engine, onChanged: refreshAll })
  const installer = usePackageInstall(refreshAll)
  const commands = useEngineCommands({
    status,
    enabled: admin && Boolean(status?.nginx || status?.caddy),
    unitName: engine.name,
    unit: engine.unit,
    control,
    testing: configTest.running,
    onTest: configTest.run,
    onReloadTested: configTest.showReload,
    onChanged: refreshAll,
  })

  // certbot being absent is a fact about the host, not a failure to report.
  const certbotGone =
    status?.certbot === false ||
    (certbot.error instanceof ApiError && certbot.error.code === "certbot_unavailable")
  const certbotAsked = Boolean(status?.certbot)

  // Every read the page shows, as Refresh waits on them, by the name the
  // header gives one that does not answer in time: a poll that is switched
  // off is not asked and not waited for.
  const answers: Record<string, Answer> = {
    "the proxy status": { at: statusAt, error: statusError },
    sites: { at: vhosts.data?.at, error: vhosts.error },
    certificates: { at: certs.data?.at, error: certs.error },
    streams: { at: streams.data?.at, error: streams.error },
    ports: { at: ports.data?.at, error: ports.error },
    ...(engine.name ? { [engine.name]: { at: engine.fetchedAt, error: engine.error } } : {}),
    ...(certbotAsked ? { renewal: { at: certbot.data?.at, error: certbot.error } } : {}),
  }
  // What each source had said when Refresh was pressed, and whether the wait
  // for the rest has run out.
  const [asked, setAsked] = useState<{ answers: Record<string, Answer>; overdue: boolean }>()
  useEffect(() => {
    if (!asked || asked.overdue) return
    const timer = setTimeout(
      () => setAsked((current) => (current === asked ? { ...asked, overdue: true } : current)),
      REFRESH_DEADLINE_MS,
    )
    return () => clearTimeout(timer)
  }, [asked])
  const waiting = asked ? unanswered(asked.answers, answers) : []
  const refreshing = waiting.length > 0 && !asked?.overdue
  const late = asked?.overdue ? waiting : []
  // The age the page vouches for is that of its oldest reading. A source
  // that failed shows none of its reading, so it has no age to count — but
  // the status goes on drawing the engine line from its last answer, so that
  // answer's age still counts.
  const updatedAt = oldestReading([
    statusAt,
    engine.fetchedAt,
    readable(vhosts)?.at,
    readable(certs)?.at,
    readable(streams)?.at,
    readable(ports)?.at,
    certbotAsked && !certbotGone ? readable(certbot)?.at : undefined,
  ])
  const refreshEverything = () => {
    setSortAfter(upstreams.lastSuccess ?? 0)
    setAsked({ answers, overdue: false })
    refreshStatus()
    engine.refresh()
    vhosts.refresh()
    certs.refresh()
    if (certbotAsked) certbot.refresh()
    streams.refresh()
    ports.refresh()
    upstreams.refresh()
    traffic.refresh()
    configTest.refreshLast()
  }

  const sites = readable(vhosts)?.value
  const certificates = readable(certs)?.value
  const streamStatus = readable(streams)?.value
  const listeners = readable(ports)?.value
  const upstreamReport = upstreams.error ? undefined : upstreams.data
  const siteTraffic = traffic.error ? undefined : traffic.data?.sites
  const trafficBySite = new Map(
    (siteTraffic ?? []).filter((t) => t.status === "available").map((t) => [t.site, t]),
  )
  const hosts = sites ?? []
  const onTls = hosts.filter((v) => v.tls).length
  const disabled = hosts.filter(isParked).length
  // The ports page's own split, so the figure clicked through is on that page.
  const reach = useMemo(() => tallyReach(foldDualStack(listeners ?? [])), [listeners])
  // The line says of the certificates what the Certificates section's head
  // says under it (`certificateDigest`): "1 not valid" for one that is only
  // due for renewal contradicted the section a few rows down.
  const certificateHead = useMemo(() => certificateDigest(certificates ?? []).head, [certificates])
  const verdict = routeVerdict(sites ?? [], upstreamReport)
  const renewal = readable(certbot)?.value

  // Loading until the status first answers, and its error once it fails —
  // the page used to render nothing at all.
  if (!status) {
    return <PageState title="Proxy & TLS" error={statusError} onRetry={refreshStatus} />
  }

  const hasEngine = status.nginx || status.caddy
  // Only the verbs that change whether it runs are said in place of its state.
  const underWay =
    control.pending === "start" || control.pending === "restart" || control.pending === "stop"
      ? PARTICIPLE[control.pending]
      : undefined
  // An engine that is not running serves nothing, whatever its files say.
  const stopped = Boolean(engine.unit) && engineRun(engine.unit!) === "stopped"

  // The four figures the tiles held, as facts after the engine's own: each
  // opens its page, and one whose source failed says so with the reason.
  const facts: InventoryFact[] = [
    {
      key: "sites",
      href: "/proxy/sites",
      error: vhosts.error,
      text: sites && `${plural(hosts.length, "site")}, ${onTls} on TLS`,
    },
    ...(disabled > 0 && sites
      ? [
          {
            key: "disabled",
            href: "/proxy/sites",
            text: `${disabled} disabled`,
            tone: "warning" as const,
          },
        ]
      : []),
    {
      key: "certificates",
      href: "/proxy/certificates",
      error: certs.error,
      count: certificateHead?.tone && certificates && plural(certificates.length, "certificate"),
      text:
        certificates &&
        (certificateHead?.tone ? certificateHead.text : plural(certificates.length, "certificate")),
      tone: certificateHead?.tone,
    },
    {
      key: "streams",
      href: "/proxy/streams",
      error: streams.error,
      text:
        streamStatus &&
        (streamStatus.streams.length > 0 && !streamStatus.included
          ? `${plural(streamStatus.streams.length, "stream")}, not read by nginx`
          : plural(streamStatus.streams.length, "stream")),
      tone:
        streamStatus && streamStatus.streams.length > 0 && !streamStatus.included
          ? ("warning" as const)
          : undefined,
    },
    {
      key: "ports",
      // The ports page's own split, so the figure clicked through is on that page.
      href: portsHref({ reach: "internet" }),
      error: ports.error,
      text: listeners && `${plural(reach.internet, "port")} internet-facing`,
      title: listeners && privateNetworksHint(reach),
    },
  ]
  // With no engine, "0 sites, 0 on TLS · 0 certificates · 0 streams" says
  // what the setup under the line says better; the open ports still matter.
  // With one, a zero count of certificates or streams is dropped too: the
  // Certificates section says there are none with the way to issue one, and
  // a host with no streams has nothing to open on Streams.
  const none = (fact: InventoryFact) =>
    (fact.key === "certificates" && certificates?.length === 0) ||
    (fact.key === "streams" && streamStatus?.streams.length === 0)
  // The facts that want action lead: on a phone the line is one line that
  // clips what does not fit, and "2 certificates, 2 not valid" was clipped
  // behind "3 sites, 2 on TLS". Danger first, then a source that failed and
  // warnings, then the expected counts; each keeps its order within its rank.
  const urgency = (fact: InventoryFact) =>
    fact.tone === "danger" ? 0 : fact.error || fact.tone === "warning" ? 1 : 2
  const inventory = facts
    .filter((fact) => hasEngine || fact.key === "ports")
    .filter((fact) => fact.error || (fact.text && !none(fact)))
    .map((fact, at) => ({ fact, at }))
    .sort((a, b) => urgency(a.fact) - urgency(b.fact) || a.at - b.at)
    .map(({ fact }) => fact)
  // What wants action goes in the line's urgent slot, which leads the engine's
  // own facts (ingress, certbot): "2 certificates, 2 not valid" before
  // "certbot", so a phone's one line of facts still shows it.
  const wanting = inventory.filter((fact) => urgency(fact) < 2)
  const counted = inventory.filter((fact) => urgency(fact) === 2)
  const inventoryFact = (fact: InventoryFact) =>
    fact.error ? (
      <Fact key={fact.key} className="font-medium text-warning" title={errorMessage(fact.error)}>
        {`couldn't read ${fact.key}`}
      </Fact>
    ) : (
      <Fact key={fact.key}>
        <Link
          href={fact.href}
          title={fact.title}
          className={cn(
            // A fact that opens its page is a link on the line: underlined at
            // rest (INLINE_LINK) and a finger's press wide (hit-area).
            INLINE_LINK,
            "hit-area transition-colors hover:text-foreground",
            fact.tone === "danger" && "font-medium text-destructive",
            fact.tone === "warning" && "font-medium text-warning",
          )}
        >
          {/* A phone's one line keeps the words that want action. */}
          {fact.count && <span className="max-sm:hidden">{fact.count}, </span>}
          {fact.text}
        </Link>
      </Fact>
    )
  // Urgent facts can fill the compact line. The menu still leads to the
  // same incidents with the current count, never a cached reassuring zero.
  const subjects = admin && !alerts.error ? (alerts.data?.subjects ?? []) : []
  const firing = subjects.filter((subject) => subject.state === "firing").length
  const holding = subjects.filter((subject) => subject.state === "pending").length
  const alertLabel =
    firing > 0
      ? `${plural(firing, "alert")} firing`
      : holding > 0
        ? `${plural(holding, "alert")} holding`
        : undefined
  const alertVerbs: MenuVerb[] = admin
    ? [
        {
          key: "alerts",
          label: "Alerts",
          shortcut: alertLabel,
          href: "/proxy/alerts",
          internal: true,
        },
      ]
    : []
  // A route's file name is the dashboard's; the name its visitors type is
  // what a request's row and a failure say.
  const labelOf = (site: string) => {
    const host = hosts.find((v) => v.name === site)
    return host ? siteTitle(host) : site
  }

  return (
    <Page rise>
      <PageContext title="Proxy & TLS" />
      {statusError && <ErrorState error={statusError} onRetry={refreshStatus} />}

      <EngineIdentity
        status={status}
        unit={engine.unit}
        unitName={engine.name}
        unitError={engine.error}
        fetchedAt={engine.fetchedAt}
        statusAt={statusAt}
        pending={underWay}
        onStartAtBoot={admin ? () => control.run("enable") : undefined}
        serviceBusy={control.pending}
        certbotVersion={renewal?.version}
        renewSource={renewal ? (renewal.renewSource ?? null) : undefined}
        urgent={
          <>
            {/* What is firing is the most urgent fact the line has. */}
            {alertLabel && (
              <Fact>
                <Link
                  href="/proxy/alerts"
                  className={cn(
                    "numeric hit-area font-medium",
                    INLINE_LINK,
                    firing > 0 ? "text-destructive" : "text-warning",
                  )}
                >
                  {alertLabel}
                </Link>
              </Fact>
            )}
            {late.length > 0 && (
              <Fact className="font-medium text-warning" title={late.join(", ")}>
                {noAnswerLabel(late)}
              </Fact>
            )}
            {wanting.map(inventoryFact)}
          </>
        }
        inventory={counted.map(inventoryFact)}
        modules={status.nginx && <ModulesFact admin={admin} installer={installer} />}
        verdict={
          verdict &&
          (verdict.tone === "ok" ? (
            <Status verdict={verdict.tone} label={verdict.label} />
          ) : (
            <Link
              className="flex rounded-sm focus-ring hover:underline"
              href="/proxy/sites?chip=down"
              aria-label={`${verdict.label}, show sites with an upstream down`}
            >
              <Status verdict={verdict.tone} label={verdict.label} />
            </Link>
          ))
        }
        command={commands.command}
        menu={
          <>
            {/* The phone takes off-line facts out of the accessibility tree.
                Keep the age beside the menu that shows it at every width. */}
            {late.length === 0 && (
              <span className="sr-only">
                <Freshness at={updatedAt} refreshing={refreshing} />
              </span>
            )}
            <EngineMenu
              label={hasEngine ? `More ${control.engine} actions` : "More actions"}
              lead={[...commands.test, ...alertVerbs]}
              refresh={{
                at: updatedAt,
                refreshing,
                late: late.length > 0 ? noAnswerLabel(late) : undefined,
                run: refreshEverything,
              }}
              service={commands.service}
            />
          </>
        }
      />

      <EngineExtras status={status} admin={admin} installer={installer} />

      {engine.unit?.activeState === "failed" && !underWay && (
        <EngineFailure
          engine={control.engine}
          unit={engine.unit}
          onClear={admin ? () => control.run("reset-failed") : undefined}
          busy={control.pending}
        />
      )}

      {!hasEngine ? (
        <EngineSetup status={status} admin={admin} onInstalled={refreshAll} />
      ) : (
        <>
          <OverviewSites
            nginx={status.nginx}
            admin={admin}
            stopped={stopped}
            sites={sites}
            loading={
              (vhosts.loading && !vhosts.data) ||
              (!firstCheck && upstreamsPending && checkCanMove(sites, stopped))
            }
            sortAfter={upstreams.lastSuccess !== sortAfter ? sortAfter : undefined}
            upstreamState={upstreamsPending ? "Checking" : upstreams.error ? "Unknown" : undefined}
            error={vhosts.error}
            onRetry={vhosts.refresh}
            certificates={certificates}
            listeners={listeners}
            upstreams={upstreamReport}
            traffic={trafficBySite}
            actions={
              // Drawn from the first frame, so the head's count does not step
              // aside when the check lands. Pressed before then it joins the
              // check under way (`UpstreamMonitor.Report`), so there is nothing
              // to hold it for. Gone only where the check has never answered,
              // a host it cannot check; a later failure keeps it, as asking
              // again is what there is to do.
              admin &&
              status?.nginx &&
              !(upstreams.error && !upstreams.data) && (
                // The glyph is what the spinner takes the place of while the
                // check runs, so the button keeps its width and the count
                // beside it stays put.
                <Button size="xs" variant="outline" onClick={checkUpstreams} pending={checking}>
                  <RefreshClockwise />
                  Check upstreams
                </Button>
              )
            }
          />

          {/* Two short lists side by side: what runs out next, and what was
              done lately. The changes are the audit log's, which only an
              administrator reads; without them the certificates take the row. */}
          <div className={cn("grid items-start gap-8 [&>*]:min-w-0", admin && "lg:grid-cols-2")}>
            <OverviewCertificates
              list={certificates}
              loading={certs.loading && !certs.data}
              error={certs.error}
              onRetry={certs.refresh}
              certbot={status.certbot}
            />
            {admin && <RecentChanges />}
          </div>

          {/* The pane's view is in the address (`useViewTab`), which a page
              prerendered without one reads under a boundary of its own. */}
          <Suspense>
            <OverviewLogs status={status} labelOf={labelOf} traffic={siteTraffic} />
          </Suspense>
        </>
      )}
      {control.dialog}
      {commands.dialog}
    </Page>
  )
}

/**
 * How old the page is, for a reader who cannot see the menu that says it. The age is
 * the oldest reading's, so a five-minute-old certificate list is not vouched
 * for by a sites list read a moment ago; while a refresh is out it says so
 * instead, until the last source answers or a warning takes its place.
 */
function Freshness({ at, refreshing }: { at: number | undefined; refreshing: boolean }) {
  if (refreshing) return "Refreshing…"
  return at === undefined ? null : <Ago at={at} verb="Updated" units={2} />
}
