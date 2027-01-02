"use client"

import { Explain } from "@/components/explain"
import { StaleNotice } from "@/components/stale"
import { Fact, FactLine } from "@/components/fact-line"

import { useAuth } from "@/hooks/use-auth"
import { useEffect, useState } from "react"
import { ArrowLeftRight, Plus, RefreshClockwise, Wrench } from "@/components/icons"
import { get } from "@/lib/api"
import { currentRow, editCurrent } from "@/lib/current-row"
import { bytes, calendarDate, compactCount, plural, relativeTime } from "@/lib/format"
import type {
  CounterTotal,
  GatewayForward,
  GatewayNAT,
  GatewayView,
  NetworkLink,
} from "@/lib/types"
import { useViewState } from "@/lib/view-state"
import { usePoll } from "@/hooks/use-poll"

import { IdentityHeader } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { Section } from "@/components/section"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu, type Verb } from "@/components/verbs"
import { firewallProduct } from "@/components/network/firewall-words"
import { entryAdmission, gatewayState } from "@/components/network/gateway/evidence"
import { ForwardList, ForwardSheet } from "@/components/network/gateway/forwards"
import { ProxyHandoffs } from "@/components/network/gateway/handoffs"
import { NATList, NATSheet } from "@/components/network/gateway/nat"
import {
  GatewayNotices,
  PolicyEvidence,
  useAdmissionRepair,
} from "@/components/network/gateway/notices"
import { ChoiceListSkeleton } from "@/components/choice-row"

type Sheet = { kind: "forward"; forward?: GatewayForward } | { kind: "nat"; entry?: GatewayNAT }

/** What each list held at the last visit, so the grey page is the page's own shape. */
type Shape = { forwards: number; nat: number }
const FIRST_VISIT: Shape = { forwards: 2, nat: 1 }

/**
 * What this server passes on, and to where.
 *
 * The page opens on the gateway as a project's page opens on the project: the
 * firewall it writes into as its mark, whether its entries are in force
 * beside the name, and as facts which families the kernel forwards, how many
 * forwards and NAT entries are in force, and whether the firewall lets a
 * translated connection through, as a dot and a word with the evidence for
 * it behind a press. Forward a port is its command; sharing a network, a
 * repair of the dashboard's own admission rules and the refresh are behind
 * the menu.
 *
 * Then the forwards and the NAT entries as lit cards, each with its state as a word in a column of
 * its own and opening the editor it is changed in; what each kind has carried is its section's own
 * total, at the head's far end. A firewall that will not let the gateway write (firewalld, or
 * another table that drops forwarded traffic) is said above them with the rule to add, and the
 * commands are off. The reverse proxy, TCP and UDP streams and certificates are not here: they are
 * lit cards into Proxy & TLS, where their engine lives.
 *
 * It opened on a block of sentences about policy, then a picture of each
 * forward and NAT entry wired through this server (until 0.9.22, #721: the
 * cards say the same port, target and way out), and under it stood four
 * tiles and a paragraph about counters. The sentences are behind the
 * admission word and each row's state word; the tiles' figures are the
 * identity's facts and the sections' totals; and the paragraph is the ⓘ
 * beside those totals.
 *
 * The page has its shape before the first read lands: the line, and each
 * section's head over as many grey rows as it held last time.
 */
export default function NetworkGatewayPage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const gateway = usePoll<GatewayView>(
    (signal) => get("/network/gateway", undefined, signal),
    5_000,
  )
  const links = usePoll<NetworkLink[]>((signal) => get("/network/links", undefined, signal), 30_000)
  const [sheet, setSheet] = useState<Sheet>()
  const [shape, setShape] = useViewState<Shape>("network.gateway.shape", FIRST_VISIT)
  const currentForward = currentRow(gateway, (now) => now.forwards)
  const currentNAT = currentRow(gateway, (now) => now.nat)
  const openForward = (forward?: GatewayForward) => {
    if (!forward) return setSheet({ kind: "forward" })
    void editCurrent(currentForward, forward, (now) => setSheet({ kind: "forward", forward: now }))
  }
  const openNAT = (entry?: GatewayNAT) => {
    if (!entry) return setSheet({ kind: "nat" })
    void editCurrent(currentNAT, entry, (now) => setSheet({ kind: "nat", entry: now }))
  }
  const admission = useAdmissionRepair(gateway.data, gateway.refresh)

  const view = gateway.data
  const forwards = view?.forwards.length
  const nat = view?.nat.length
  useEffect(() => {
    if (forwards === undefined || nat === undefined) return
    setShape((held) => (held.forwards === forwards && held.nat === nat ? held : { forwards, nat }))
  }, [forwards, nat, setShape])

  const failed = !view && Boolean(gateway.error)
  // An account that cannot make an entry is drawn no command for one; an
  // administrator on a firewall the gateway may not write keeps the commands,
  // off, under the notice that says why.
  const writable = admin && Boolean(view?.capability.writable)
  const devices = links.data ?? []
  const verbs: Verb[] = [
    ...(admin
      ? [
          {
            key: "nat",
            label: "Share a network",
            icon: Plus,
            run: () => openNAT(),
            disabled: !writable,
          },
        ]
      : []),
    ...(admission.offered
      ? [{ key: "repair", label: "Repair owned rules", icon: Wrench, run: admission.repair }]
      : []),
    { key: "refresh", label: "Refresh", icon: RefreshClockwise, run: gateway.refresh },
  ]
  const entries = view && entryAdmission(view)
  const state = view && gatewayState(view)
  const inForce = (enabled: boolean) => enabled && Boolean(view?.loaded)
  const made = view?.nat.filter((n) => n.owner).length ?? 0
  // Keep admission and its warnings ahead of counts. On a phone the same
  // evidence screen carries every fact the one-line header has to leave off.
  const warnings = Object.entries(entries ?? {}).flatMap(([family, counts]) => {
    const readings = [
      counts.absent && `${counts.absent} missing`,
      counts.unreadable && `${counts.unreadable} unreadable`,
      counts.unsupported && `${counts.unsupported} unsupported`,
    ].filter(Boolean)
    return readings.length ? [`${family} entry admission · ${readings.join(", ")}`] : []
  })
  const forwarding = view && (
    <>
      <span className={!view.forwarding.ipv4 && entries?.IPv4.active ? "text-warning" : undefined}>
        IPv4 {view.forwarding.ipv4 ? "forwarding" : "not forwarding"}
      </span>
      {" · "}
      <span className={!view.forwarding.ipv6 && entries?.IPv6.active ? "text-warning" : undefined}>
        IPv6 {view.forwarding.ipv6 ? "forwarding" : "off"}
      </span>
    </>
  )
  const forwardCount =
    view &&
    `${view.forwards.filter((f) => inForce(f.enabled)).length} of ${plural(view.forwards.length, "forward")}`
  const natCount =
    view &&
    `${view.nat.filter((n) => inForce(n.enabled)).length} of ${view.nat.length} NAT${made > 0 ? ` · ${made} made by the VPN page` : ""}`

  return (
    <Page rise>
      <PageContext title="Gateway" />
      <IdentityHeader
        label="About the gateway"
        oneLine
        mark={firewallProduct(view?.capability.firewall)}
        fallback={ArrowLeftRight}
        title="Gateway"
        state={
          state ? (
            <Status tone={state.tone} label={state.label} />
          ) : failed ? (
            <Status tone="danger" label="Not read" />
          ) : (
            <span className="text-xs font-medium">
              <TextShimmer>Reading the gateway…</TextShimmer>
            </span>
          )
        }
        facts={
          view ? (
            <FactLine>
              <Fact priority>
                <PolicyEvidence
                  view={view}
                  onRepair={admission.offered ? admission.repair : undefined}
                >
                  <p>{forwarding}</p>
                  {warnings.map((warning) => (
                    <p key={warning} className="text-warning">
                      {warning}
                    </p>
                  ))}
                  <p className="numeric">
                    {forwardCount} · {natCount}
                  </p>
                </PolicyEvidence>
              </Fact>
              {warnings.map((warning) => (
                <Fact key={warning} className="numeric text-warning">
                  {warning}
                </Fact>
              ))}
              <Fact>
                <span data-testid="gateway-forwarding">{forwarding}</span>
              </Fact>
              <Fact className="numeric">{forwardCount}</Fact>
              <Fact className="numeric">{natCount}</Fact>
            </FactLine>
          ) : failed ? (
            <span>The gateway could not be read.</span>
          ) : (
            <span className="flex w-full min-w-0">
              <Skeleton className="my-0.5 h-3 w-80 max-w-full" />
            </span>
          )
        }
        command={
          admin && (
            <Button size="sm" onClick={() => openForward()} disabled={!writable}>
              <Plus className="size-3.5" />
              Forward a port
            </Button>
          )
        }
        menu={<VerbMenu verbs={verbs} label="Gateway actions" />}
      />
      {view && (
        <StaleNotice
          reading="network state"
          error={gateway.error}
          refresh={gateway.refresh}
          lastSuccess={gateway.lastSuccess}
        />
      )}
      {view && <GatewayNotices view={view} />}

      {failed ? (
        <ErrorState error={gateway.error!} onRetry={gateway.refresh} />
      ) : (
        <>
          <Panel>
            <PanelHeader title="Port forwards">
              <Carried
                count={view?.forwards.length}
                packets={view?.forwards.reduce((n, f) => n + f.packets, 0)}
                bytes={view?.forwards.reduce((n, f) => n + f.bytes, 0)}
                totals={view?.forwards.map((f) => f.total)}
                view={view}
              />
            </PanelHeader>
            <PanelBody>
              {!view ? (
                <Rows count={shape.forwards} />
              ) : view.forwards.length === 0 ? (
                <EmptyNote>No port is forwarded.</EmptyNote>
              ) : (
                <ForwardList
                  forwards={view.forwards}
                  flows={view.flows}
                  writable={writable}
                  current={currentForward}
                  onOpen={openForward}
                  onChanged={gateway.refresh}
                />
              )}
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHeader
              title="NAT"
              // The counter help reaches 14px above its line and under it, Share 6px.
              className="pointer-coarse:mb-1 pointer-coarse:gap-y-5"
              actions={
                admin && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => openNAT()}
                    disabled={!writable}
                  >
                    <Plus aria-hidden />
                    Share a network
                  </Button>
                )
              }
            >
              <Carried
                count={view?.nat.length}
                packets={view?.nat.reduce((n, e) => n + e.packets + (e.inPackets ?? 0), 0)}
                bytes={view?.nat.reduce((n, e) => n + e.bytes + (e.inBytes ?? 0), 0)}
                totals={view?.nat.flatMap((e) => [e.total, e.inTotal])}
                view={view}
              />
            </PanelHeader>
            <PanelBody>
              {!view ? (
                <Rows count={shape.nat} />
              ) : view.nat.length === 0 ? (
                <EmptyNote>No network is shared out.</EmptyNote>
              ) : (
                <NATList
                  entries={view.nat}
                  flows={view.flows}
                  writable={writable}
                  current={currentNAT}
                  onOpen={openNAT}
                  onChanged={gateway.refresh}
                />
              )}
            </PanelBody>
          </Panel>

          <Section title="Proxy & TLS">
            <ProxyHandoffs />
          </Section>
        </>
      )}

      {view && sheet?.kind === "forward" && (
        <ForwardSheet
          key={sheet.forward?.id ?? "new"}
          forward={sheet.forward}
          current={currentForward}
          links={devices}
          writable={writable}
          onOpenChange={(open) => !open && setSheet(undefined)}
          onSaved={gateway.refresh}
        />
      )}
      {view && sheet?.kind === "nat" && (
        <NATSheet
          key={sheet.entry?.id ?? "new"}
          entry={sheet.entry}
          current={currentNAT}
          links={devices}
          writable={writable}
          onOpenChange={(open) => !open && setSheet(undefined)}
          onSaved={gateway.refresh}
        />
      )}
      {admission.dialog}
    </Page>
  )
}

/**
 * A section's own total, at the far end of its title line: how many entries,
 * what they have carried since the table was loaded and, where the server
 * keeps it, in all across reloads. What the counters are and what they miss
 * is the ⓘ after it. On a phone it is the line under the title, at one
 * height whatever it says, so the rows under it start in one place.
 */
function Carried({
  count,
  packets,
  bytes: carried,
  totals,
  view,
}: {
  count?: number
  packets?: number
  bytes?: number
  totals?: (CounterTotal | undefined)[]
  view?: GatewayView
}) {
  const kept = (totals ?? []).filter((t) => t !== undefined)
  const all = kept.reduce((n, t) => n + t.packets, 0)
  const since = kept
    .map((t) => t.since)
    .filter((t): t is string => Boolean(t))
    .sort()[0]
  return (
    <p className="numeric ml-auto flex min-w-0 items-center gap-1.5 text-hint leading-4 text-muted-foreground max-sm:order-last max-sm:min-h-4 max-sm:basis-full">
      {count === undefined ? (
        <Skeleton className="h-3 w-40" />
      ) : count === 0 ? (
        <span>0</span>
      ) : (
        <>
          <span className="truncate">
            {count} · {compactCount(packets ?? 0)} packets · {bytes(carried ?? 0)} since load
            {since && (
              <span className="max-sm:hidden">
                {" "}
                · {compactCount(all)} since {calendarDate(since)}
              </span>
            )}
          </span>
          {view?.counters && view.loaded && (
            <Explain label="About these counters">
              Live counters belong to table generation {view.counters.generation}
              {view.counters.observedAt
                ? `, last recorded ${relativeTime(view.counters.observedAt)}`
                : ", not yet recorded"}
              . {since && `${compactCount(all)} packets since ${calendarDate(since)}. `}
              Totals carry across reloads. {view.counters.gap}
            </Explain>
          )}
        </>
      )}
    </p>
  )
}

/** A section's rows while the first read is out: as many as it held last time, at their height. */
function Rows({ count }: { count: number }) {
  if (count === 0) return <Skeleton aria-hidden className="h-9 w-full rounded-lg" />
  return <ChoiceListSkeleton rows={count} />
}
