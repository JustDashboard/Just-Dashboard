"use client"

import { Explain } from "@/components/explain"
import Link from "next/link"
import { useState } from "react"
import { Route as RouteGlyph } from "@/components/icons"
import { get } from "@/lib/api"
import { duration } from "@/lib/format"
import type { BGPPolicy, BGPRoutesView, BGPView } from "@/lib/types"
import type { PollState } from "@/hooks/use-poll"
import { useColumnWidth } from "@/hooks/use-column-width"

import { Panel, PanelBody, PanelHeader, PanelToolbar } from "@/components/panel"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { MissingThing } from "@/components/missing-thing"
import { InstallHandoff, usePackageKnown } from "@/components/install-handoff"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { BREAKPOINTS, useBreakpoint } from "@/lib/breakpoints"

type Peer = BGPView["families"][number]["peers"][number] & { family: string; localAs: number }

/**
 * BGP and OSPF through FRR, where it runs: every neighbour with its state,
 * uptime, prefixes and the filters FRR names for it, the OSPF adjacencies,
 * and a route browser over a bounded table or one prefix, each a framed
 * table of one-line rows. Read only — FRR's own configuration is a file the
 * operator edits, and the dashboard does not pretend to be a second editor
 * for it, nor a failover controller; FRR's sentence saying so is behind the
 * ⓘ beside its state.
 *
 * Without FRR the view says what BGP needs here, which is a provider that
 * peers with customers (Vultr, Hetzner's dedicated servers, Equinix Metal,
 * most colocation): installing FRR on a VPS whose provider offers no session
 * gets a daemon with nobody to talk to.
 */
export function BGPPanel({ read }: { read: PollState<BGPView> }) {
  const bgp = read.data
  if (!bgp)
    return (
      <Panel aria-label="BGP" aria-busy={!read.error}>
        <PanelHeader title="BGP" />
        <PanelBody>
          {read.error ? (
            <ErrorState error={read.error} onRetry={read.refresh} retryable />
          ) : (
            <Skeleton className="h-56 w-full rounded-xl" />
          )}
        </PanelBody>
      </Panel>
    )
  if (!bgp.installed)
    return (
      <Panel aria-label="BGP">
        <PanelHeader title="BGP" actions={<Status tone="unknown" label="FRR not installed" />} />
        <PanelBody>
          <FrrMissing onInstalled={read.refresh} />
        </PanelBody>
      </Panel>
    )
  const peers: Peer[] = bgp.families.flatMap((f) =>
    f.peers.map((p) => ({ ...p, family: f.name, localAs: f.localAs })),
  )
  const up = peers.filter((p) => p.state === "Established").length
  return (
    <div className="min-w-0 space-y-8">
      <Panel aria-label="BGP">
        <PanelHeader
          title="BGP"
          actions={
            <>
              <Status
                tone={bgp.running ? "running" : "stopped"}
                label={
                  !bgp.running
                    ? "FRR installed, not running"
                    : peers.length > 0
                      ? `FRR running · ${up} of ${peers.length} established`
                      : "FRR running"
                }
              />
              {bgp.readOnly && <Explain label="Where BGP is configured">{bgp.readOnly}</Explain>}
            </>
          }
        />
        {(bgp.error || peers.length === 0) && (
          <PanelBody>
            {bgp.error ? (
              <Notice tone="danger" title="FRR could not be read">
                {bgp.error}
              </Notice>
            ) : (
              <EmptyState
                icon={RouteGlyph}
                title="No BGP neighbours"
                description={`FRR is ${bgp.running ? "running" : "installed but not running"} with no BGP neighbours configured.`}
              />
            )}
          </PanelBody>
        )}
      </Panel>
      {peers.length > 0 && <Neighbours peers={peers} />}
      {(bgp.ospf?.length ?? 0) > 0 && <Adjacencies neighbours={bgp.ospf!} />}
      {peers.length > 0 && <RouteBrowser families={bgp.families.map((f) => f.name)} />}
    </div>
  )
}

const FRR_PITCH =
  "BGP needs a provider that offers a session to its customers: most colocation, Vultr, Equinix Metal, Hetzner’s dedicated servers."

/**
 * Where FRR is not installed: the install in place where this server's
 * package manager has it, as WireGuard and Tailscale install on the VPN page,
 * and the way to Packages where it cannot say. The step's place is held
 * while the package manager is asked, so the block keeps one height.
 */
function FrrMissing({ onInstalled }: { onInstalled: () => void }) {
  const known = usePackageKnown("frr")
  if (known === "known")
    return (
      <InstallHandoff
        pkg="frr"
        products={[]}
        icon={RouteGlyph}
        title="FRR is not installed"
        onInstalled={onInstalled}
        phases={false}
      >
        {FRR_PITCH}
      </InstallHandoff>
    )
  return (
    <MissingThing
      size="block"
      reason="not-installed"
      icon={RouteGlyph}
      title="FRR is not installed"
      step={
        known === "asking" ? (
          <Skeleton className="h-(--control-compact) w-28 rounded-md" />
        ) : (
          <Button asChild size="sm" variant="outline">
            <Link href="/packages?q=frr">Find FRR in Packages</Link>
          </Button>
        )
      }
    >
      {FRR_PITCH}
    </MissingThing>
  )
}

function peerTone(state: string) {
  return state === "Established" ? "running" : state === "Idle" ? "danger" : "warning"
}

function Neighbours({ peers }: { peers: Peer[] }) {
  const [body, width] = useColumnWidth()
  return (
    <Panel framed aria-label="BGP neighbours">
      <PanelHeader title="Neighbours" count={peers.length} />
      <PanelBody ref={body} flush>
        {width >= BREAKPOINTS.md ? (
          <Table
            className="table-fixed @max-4xl/neighbours:[&_td]:px-2 @max-4xl/neighbours:[&_th]:px-2"
            containerClassName="@container/neighbours"
          >
            <TableHeader>
              <TableRow>
                <TableHead className="w-[26%]">Neighbour</TableHead>
                <TableHead className="w-[14%]">AS</TableHead>
                <TableHead className="w-[13%]">State</TableHead>
                <TableHead className="w-[9%] text-right">Up for</TableHead>
                <TableHead className="w-[7%] text-right">In</TableHead>
                <TableHead className="w-[7%] text-right">Out</TableHead>
                <TableHead>Filters</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {peers.map((p) => (
                <TableRow key={`${p.family}:${p.address}`} className="h-11">
                  <TableCell className="py-0">
                    <Named name={p.address} detail={p.description ?? p.hostname ?? p.family} />
                  </TableCell>
                  <TableCell className="numeric py-0 font-id whitespace-nowrap">
                    {p.remoteAs} <span className="text-muted-foreground">← {p.localAs}</span>
                  </TableCell>
                  <TableCell className="py-0">
                    <Status tone={peerTone(p.state)} label={p.state} />
                  </TableCell>
                  <TableCell className="numeric py-0 text-right whitespace-nowrap">
                    {p.uptimeSeconds ? duration(p.uptimeSeconds) : "—"}
                  </TableCell>
                  <TableCell className="numeric py-0 text-right font-id">
                    {p.prefixesReceived}
                  </TableCell>
                  <TableCell className="numeric py-0 text-right font-id">
                    {p.prefixesSent}
                  </TableCell>
                  <TableCell className="py-0">
                    <PolicyNames policy={p.policy} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <ul aria-label="BGP neighbours" className="divide-y divide-hairline">
            {peers.map((p) => (
              <li
                key={`${p.family}:${p.address}`}

                className="grid h-[4.5rem] min-w-0 grid-cols-main-end content-center items-center gap-x-3 gap-y-1 px-5 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <Named name={p.address} detail={p.description ?? p.hostname ?? p.family} />
                  <p className="numeric truncate font-id text-muted-foreground">
                    AS {p.remoteAs} ← {p.localAs} · {p.prefixesReceived} in · {p.prefixesSent} out
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <Status tone={peerTone(p.state)} label={p.state} />
                  <span className="numeric text-muted-foreground">
                    {p.uptimeSeconds ? duration(p.uptimeSeconds) : "—"}
                  </span>
                </div>
                {/* A line of its own, so the lists' names get the whole row. */}
                <p className="col-span-2 truncate text-muted-foreground">
                  {policyParts(p.policy).join(" · ") || "none named"}
                </p>
              </li>
            ))}
          </ul>
        )}
      </PanelBody>
    </Panel>
  )
}

function Adjacencies({ neighbours }: { neighbours: NonNullable<BGPView["ospf"]> }) {
  return (
    <Panel framed aria-label="OSPF neighbours">
      <PanelHeader title="OSPF neighbours" count={neighbours.length} />
      <PanelBody flush>
        <ul aria-label="OSPF neighbours" className="divide-y divide-hairline">
          {neighbours.map((n) => (
            <li
              key={`${n.version}:${n.routerId}:${n.interface}`}
              className="grid h-11 min-w-0 grid-cols-main-end items-center gap-x-4 px-5 text-xs sm:grid-cols-[minmax(0,1.4fr)_5rem_minmax(0,1fr)_minmax(0,1fr)_5rem]"
            >
              <Named name={n.routerId} detail={n.address} mono />
              <span className="text-muted-foreground max-sm:hidden">OSPFv{n.version}</span>
              <Status
                tone={n.state === "Full" ? "running" : "warning"}
                label={n.role ? `${n.state} · ${n.role}` : n.state}
              />
              <span className="truncate font-id max-sm:hidden">{n.interface ?? "—"}</span>
              <span className="numeric text-right whitespace-nowrap max-sm:hidden">
                {n.uptimeSeconds ? duration(n.uptimeSeconds) : "—"}
              </span>
            </li>
          ))}
        </ul>
      </PanelBody>
    </Panel>
  )
}

/** A name in mono with what it is called after it, on one line. */
function Named({ name, detail, mono }: { name: string; detail?: string; mono?: boolean }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
      <span className="font-id">{name}</span>
      {detail && (
        <span
          className={
            mono
              ? "truncate font-id text-muted-foreground"
              : "truncate text-hint text-muted-foreground"
          }
        >
          {detail}
        </span>
      )}
    </span>
  )
}

function policyParts(policy?: BGPPolicy) {
  if (!policy) return []
  return [
    policy.routeMapIn && `route-map in ${policy.routeMapIn}`,
    policy.routeMapOut && `route-map out ${policy.routeMapOut}`,
    policy.prefixListIn && `prefix-list in ${policy.prefixListIn}`,
    policy.prefixListOut && `prefix-list out ${policy.prefixListOut}`,
    policy.filterListIn && `filter-list in ${policy.filterListIn}`,
    policy.filterListOut && `filter-list out ${policy.filterListOut}`,
  ].filter(Boolean) as string[]
}

function PolicyNames({ policy }: { policy?: BGPPolicy }) {
  if (!policy) return <span className="text-muted-foreground">none named</span>
  const parts = policyParts(policy)
  return (
    <span className="flex min-w-0 gap-1 overflow-hidden" title={parts.join(", ")}>
      {parts.map((part) => (
        <Tag key={part} mono>
          {part}
        </Tag>
      ))}
    </span>
  )
}

/**
 * The BGP table, read on request: a family whole when it is small, or one
 * prefix's paths. A full internet table is never pulled into the page.
 */
function RouteBrowser({ families }: { families: string[] }) {
  const supported = families.filter((f) => f === "ipv4Unicast" || f === "ipv6Unicast")
  const [family, setFamily] = useState<string>(supported[0] ?? "ipv4Unicast")
  const [prefix, setPrefix] = useState("")
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<BGPRoutesView>()
  const [error, setError] = useState<string>()
  const wide = useBreakpoint("md")
  if (supported.length === 0) return null
  const read = async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      setView(
        await get<BGPRoutesView>("/network/bgp/routes", {
          family,
          prefix: prefix.trim() || undefined,
        }),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel framed aria-label="BGP routes">
      <PanelHeader title="Routes" count={view && !view.error ? view.routes.length : undefined} />
      <PanelToolbar>
        <form
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void read()
          }}
        >
          <Select
            value={family}
            onValueChange={setFamily}
            size="sm"
            aria-label="Family"
            className="w-36 max-sm:flex-1"
          >
            {supported.map((f) => (
              <SelectItem key={f} value={f}>
                {f === "ipv4Unicast" ? "IPv4 unicast" : "IPv6 unicast"}
              </SelectItem>
            ))}
          </Select>
          <Input
            aria-label="Prefix"
            value={prefix}
            onChange={(event) => setPrefix(event.target.value)}
            placeholder="One prefix, or the whole table"
            className="h-10 min-w-0 font-id placeholder:font-sans max-sm:order-first max-sm:basis-full sm:h-8 sm:max-w-64 sm:flex-1"
          />
          <Button type="submit" size="sm" variant="outline" pending={busy} disabled={busy}>
            Read routes
          </Button>
        </form>
      </PanelToolbar>
      <PanelBody flush>
        {error ? (
          <p role="alert" className="px-5 py-4 text-body text-destructive">
            {error}
          </p>
        ) : view?.error ? (
          <p className="px-5 py-4 text-body text-warning">{view.error}</p>
        ) : !view ? (
          <EmptyNote>Not read yet.</EmptyNote>
        ) : view.routes.length === 0 ? (
          <EmptyNote>No path {view.prefix ? `to ${view.prefix}` : "in this table"}.</EmptyNote>
        ) : !wide ? (
          <ul
            aria-label="BGP routes"
            className="max-h-[24rem] divide-y divide-hairline overflow-y-auto"
          >
            {view.routes.map((r, index) => (
              <li
                key={`${r.prefix}:${r.peer}:${index}`}
                className="flex h-14 min-w-0 flex-col justify-center gap-1 px-5 text-xs"
              >
                <span className="flex items-center gap-2 whitespace-nowrap">
                  <span className="font-id">{r.prefix}</span>
                  {r.best && <Tag tone="success">best</Tag>}
                  {r.multipath && <Tag>multipath</Tag>}
                  {!r.valid && <Tag tone="warning">invalid</Tag>}
                </span>
                <span className="truncate font-id text-muted-foreground">
                  via {r.nexthops.join(", ") || "—"} · path {r.path || "local"}
                  {r.localPref !== undefined && ` · pref ${r.localPref}`}
                  {r.med !== undefined && ` · MED ${r.med}`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Table containerClassName="max-h-[24rem]">
            <TableHeader>
              <TableRow>
                <TableHead>Prefix</TableHead>
                <TableHead>Next hop</TableHead>
                <TableHead>AS path</TableHead>
                <TableHead className="text-right">Local pref</TableHead>
                <TableHead className="text-right">MED</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.routes.map((r, index) => (
                <TableRow key={`${r.prefix}:${r.peer}:${index}`} className="h-11">
                  <TableCell className="py-0">
                    <span className="flex items-center gap-2 whitespace-nowrap">
                      <span className="font-id">{r.prefix}</span>
                      {r.best && <Tag tone="success">best</Tag>}
                      {r.multipath && <Tag>multipath</Tag>}
                      {!r.valid && <Tag tone="warning">invalid</Tag>}
                    </span>
                  </TableCell>
                  <TableCell className="py-0 font-id whitespace-nowrap">
                    {r.nexthops.join(", ") || "—"}
                  </TableCell>
                  <TableCell className="py-0 font-id whitespace-nowrap">
                    {r.path || "local"}
                  </TableCell>
                  <TableCell className="numeric py-0 text-right">{r.localPref ?? "—"}</TableCell>
                  <TableCell className="numeric py-0 text-right">{r.med ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </PanelBody>
    </Panel>
  )
}
