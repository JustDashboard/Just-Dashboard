"use client"

import { StaleNotice } from "@/components/stale"
import { useEffect, useMemo, useRef, useState } from "react"
import Link from "@/components/link"
import { useRouter, useSearchParams } from "next/navigation"
import { Fact } from "@/components/fact-line"
import { Linked } from "@/components/icons"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import type { Connections, PortsMeta } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useFilterHistory } from "@/components/workspace/history"
import { useHeldList } from "@/components/workspace/held-list"
import { usePoll } from "@/hooks/use-poll"
import { useIsPhone } from "@/hooks/use-mobile"

import { useAuth } from "@/hooks/use-auth"
import { PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { ChoiceList, ChoiceListSkeleton } from "@/components/choice-row"
import { IdentityHeader } from "@/components/identity-header"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { ViewTabs } from "@/components/tabs"
import { ChipCount, FilterChip } from "@/components/chips"
import { Explain } from "@/components/explain"
import { Toolbar } from "@/components/toolbar"
import { TabsContent } from "@/components/ui/tabs"
import { addressVerbs } from "@/components/security/address-verbs"
import { Button } from "@/components/ui/button"
import { portsHref } from "@/components/proxy/ports-list"
import { recentHours, type AddressBlock } from "@/lib/network/traffic"
import { BlockDialog } from "@/components/network/connections/block-dialog"
import { BlocksPanel } from "@/components/network/connections/blocks-panel"
import { ConnectionsReadings } from "@/components/network/connections/readings"
import { PeerRow } from "@/components/network/connections/rows"
import { RecordedConnections } from "@/components/network/connections/recorded"
import {
  CONNECTIONS_FILTER_DEFAULTS,
  CONNECTIONS_FILTER_KEY,
  addressHref,
  blockContext,
  blockable,
  matchPeers,
  parseAddress,
} from "@/components/network/connections/model"

/**
 * Who is talking to this machine right now.
 *
 * The ports view answers what is listening; this answers who took it up on the
 * offer, which is the question during an incident. Folded by remote address
 * rather than listed one socket per row: a busy host holds thousands, and
 * forty of them are one client — a raw table buries the single address with
 * two hundred connections underneath four hundred rows of noise.
 *
 * It opens on the server's line — its sockets, how many addresses hold them
 * and how many of those are from the internet. On a phone the searchable
 * list comes first, followed by where the callers are and what they reached
 * (`connections/readings.tsx`).
 *
 * On a phone the searchable addresses come before the breakdowns, so the
 * first callers are in reach. Each address is one card of one height: the network it is on,
 * the program it reached as that product with the ports it reached it on,
 * its sockets and active ones in columns of their own. A card opens the
 * address's own page (`connections/address-page.tsx`), which holds what the
 * peer sheet held — the tuples, what closed, the layers, a past hour, the
 * block. A past hour of the whole list is read from the socket history in
 * the same shape. A block asks why and until when, and can open an incident;
 * the blocks made here are listed under the list with their end.
 */
export function ConnectionsPanel() {
  const { can } = useAuth()
  const router = useRouter()
  const params = useSearchParams()
  const [filters, setFilters] = useFilterHistory(
    CONNECTIONS_FILTER_KEY,
    CONNECTIONS_FILTER_DEFAULTS,
  )
  const query = filters.q
  const scope = filters.scope === "public" ? "public" : "all"
  const admin = can("system.admin")
  const when = filters.when === "recorded" && admin ? "recorded" : "live"
  const setQuery = (q: string) => setFilters((previous) => ({ ...previous, q }))
  const setScope = (scope: string) => setFilters((previous) => ({ ...previous, scope }), true)
  const setWhen = (when: string) => setFilters((previous) => ({ ...previous, when }), true)
  const setHour = (hour: string) => setFilters((previous) => ({ ...previous, hour }), true)
  const hours = useMemo(() => recentHours(new Date(), 24), [])
  const [blockFor, setBlockFor] = useState<{ address: string; context: string }>()
  const phone = useIsPhone()
  const addresses = useRef<HTMLElement>(null)
  // The phone's breakdowns filter a list above them, sometimes many screens away.
  const showMatches = () => {
    if (!phone) return
    addresses.current?.focus({ preventScroll: true })
    addresses.current?.scrollIntoView({ block: "start" })
  }

  // One address named in the link is that address's page: the sheet it
  // would have opened is a page now.
  const peerParam = parseAddress(params.get("peer") ?? undefined)
  useEffect(() => {
    if (peerParam) router.replace(addressHref(peerParam))
  }, [peerParam, router])

  const { data, error, loading, refresh, lastSuccess } = usePoll<Connections>(
    (signal) => get("/connections", undefined, signal),
    10000,
  )
  const blocks = usePoll<AddressBlock[]>(
    (signal) => get("/firewall/blocks", undefined, signal),
    30_000,
  )
  // The kernel's ephemeral range tells this host's side of a connection that
  // somebody chose — a listener's port, which the ports page can name — from
  // one the kernel picked for an outgoing call, which nothing listens on.
  const range = usePoll((signal) => get<PortsMeta>("/ports/meta", undefined, signal), 0).data
    ?.ephemeralRange

  const matches = useMemo(
    () => matchPeers(data?.peers ?? [], scope, query),
    [data?.peers, scope, query],
  )
  const held = useHeldList(
    data ? matches : undefined,
    (peer) => peer.address,
    JSON.stringify(filters),
  )
  const peers = held.rows
  const fromInternet = (data?.peers ?? []).filter((p) => !p.private).length
  const blocked = new Set(
    (blocks.data ?? []).filter((b) => b.state === "active").map((b) => b.address),
  )

  const search = (
    <SearchInput
      data-workspace-search
      aria-label="Filter connections"
      placeholder="Address, port or process"
      value={query}
      onChange={(e) => setQuery(e.target.value)}
      containerClassName="sm:w-64"
    />
  )

  const readings = (
    <ConnectionsReadings
      key="readings"
      data={data}
      loading={loading}
      internetOnly={scope === "public"}
      onInternet={() => {
        setScope(scope === "public" ? "all" : "public")
        showMatches()
      }}
      onProgram={(name) => {
        setFilters((previous) => ({ ...previous, q: name, when: "live" }), true)
        showMatches()
      }}
    />
  )
  // Under both views, in the column of the list it acts on.
  const blocksPanel = (
    <BlocksPanel
      blocks={blocks.data}
      error={blocks.error}
      lastSuccess={blocks.lastSuccess}
      refresh={blocks.refresh}
    />
  )

  const liveView =
    !data && error ? (
      // A first read that failed has no shape to draw: the Live view says so
      // where its list would be, and a past hour is still a press away.
      <ErrorState error={error} onRetry={refresh} retryable />
    ) : (
      <>
        {!phone && readings}
        <section
          ref={addresses}
          tabIndex={-1}
          aria-label="Remote addresses"
          className="flex min-w-0 scroll-mt-4 flex-col gap-4 focus-ring"
        >
          <Toolbar>
            {/* One choice, so it is named as one; `contents` keeps the two
                chips items of the toolbar's own wrap, as they were before
                they had a group. */}
            <div role="group" aria-label="Which peers to show" className="contents">
              <FilterChip selected={scope === "all"} onClick={() => setScope("all")}>
                Everything
                {data && <ChipCount>{data.peers.length}</ChipCount>}
              </FilterChip>
              <FilterChip selected={scope === "public"} onClick={() => setScope("public")}>
                From the internet
                {data && <ChipCount>{fromInternet}</ChipCount>}
              </FilterChip>
            </div>
            {search}
          </Toolbar>
          {!data ? (
            <ChoiceListSkeleton rows={4} lines={2} />
          ) : peers.length === 0 ? (
            query.trim() ? (
              <EmptyNote>No connection matches &ldquo;{query.trim()}&rdquo;.</EmptyNote>
            ) : (
              <EmptyState
                icon={Linked}
                title={
                  scope === "public" ? "Nothing connected from the internet" : "No connections"
                }
                description={
                  scope === "public"
                    ? "Every caller is on a private network or the tailnet."
                    : undefined
                }
                action={
                  <Link
                    href={portsHref({})}
                    className="rounded-sm text-body font-medium underline-offset-2 focus-ring hover:underline"
                  >
                    What is listening
                  </Link>
                }
              />
            )
          ) : (
            <ChoiceList aria-label="Live addresses">
              {peers.map((peer) => (
                <PeerRow
                  key={peer.address}
                  peer={peer}
                  blocked={blocked.has(peer.address)}
                  range={range}
                  verbs={addressVerbs({
                    ip: peer.address,
                    block:
                      admin && blockable(peer.address, peer.private) && !blocked.has(peer.address)
                        ? () => setBlockFor({ address: peer.address, context: blockContext(peer) })
                        : undefined,
                    blocking: blockFor?.address === peer.address,
                    navigate: (href) => router.push(href),
                  }).map((verb) => ({ ...verb, inline: false }))}
                />
              ))}
            </ChoiceList>
          )}
          {data && data.peers.length > 0 && (
            <p className="flex items-center gap-1.5 text-hint text-muted-foreground">
              <span className="numeric">
                {peers.length} of {plural(data.peers.length, "address", "addresses")}
              </span>
              {data.quality && (
                <Explain label="What this read cannot see">
                  {data.quality.intervalSeconds > 0
                    ? `Read ${Math.round(data.quality.intervalSeconds)}s after the last; connections shorter than that may be missing. `
                    : "The first read of this table; nothing is known of what came before. "}
                  {data.quality.closedSinceLast > 0 &&
                    `${plural(data.quality.closedSinceLast, "connection")} closed since the last read. `}
                  {data.quality.unconnectedUdp > 0 &&
                    `${plural(data.quality.unconnectedUdp, "unconnected UDP socket")} have no peer to list. `}
                  Socket counts include connections still opening or closing.
                </Explain>
              )}
            </p>
          )}
        </section>
        {phone && readings}
      </>
    )
  const pending = when === "live" && held.pending > 0 && (
    <Button size="xs" aria-label={`Show ${held.pending} new addresses`} onClick={held.reveal}>
      <span role="status">
        {held.pending} new<span className="max-sm:sr-only"> addresses</span>
      </span>
      · Show
    </Button>
  )

  return (
    <Workspace
      name="Connections"
      openItems={false}
      refresh={() => {
        held.reveal()
        refresh()
      }}
      escape={() => {
        if (!query && scope === "all") return false
        setFilters((previous) => ({ ...previous, q: "", scope: "all" }), true)
        return true
      }}
    >
      <PageContext eyebrow="Network" title="Connections" />
      <IdentityHeader
        className="animate-rise"
        fallback={Linked}
        title="Connections"
        facts={
          data ? (
            <>
              <Fact className="numeric text-foreground">{plural(data.total, "socket")}</Fact>
              <Fact className="numeric">
                {plural(data.peers.length, "remote address", "remote addresses")},{" "}
                <span className={cn(fromInternet > 0 && "text-warning")}>
                  {fromInternet} from the internet
                </span>
              </Fact>
            </>
          ) : (
            <span>
              {error ? "The connection table could not be read" : "Reading the connection table…"}
            </span>
          )
        }
        // Drawn in every state, so the line has its one shape before the
        // first read lands.
        state={
          error ? (
            <Status tone="warning" label="read failed" />
          ) : data ? (
            <Status state="running" label="read every 10s" />
          ) : (
            <Status tone="unknown" label="reading" />
          )
        }
        menu={<WorkspaceHelp />}
      />

      <StaleNotice
        reading="network state"
        error={data ? error : undefined}
        refresh={refresh}
        lastSuccess={lastSuccess}
      />

      {admin ? (
        <ViewTabs
          pageViews
          label="Which connections"
          views={[
            { key: "live", label: "Live", count: data ? matches.length : undefined },
            { key: "recorded", label: "A past hour" },
          ]}
          value={when}
          onValueChange={setWhen}
          trailing={pending || undefined}
        >
          <TabsContent value="live" className="flex min-w-0 flex-col gap-6">
            {when === "live" && (
              <>
                {liveView}
                {blocksPanel}
              </>
            )}
          </TabsContent>
          <TabsContent value="recorded" className="flex min-w-0 flex-col gap-6">
            {when === "recorded" && (
              <>
                <RecordedConnections
                  hours={hours}
                  hour={filters.hour}
                  onHour={setHour}
                  query={query}
                  search={search}
                />
                {blocksPanel}
              </>
            )}
          </TabsContent>
        </ViewTabs>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 items-center justify-between gap-4">
            <h2 className="flex h-10 items-center text-title font-semibold">Live connections</h2>
            {pending}
          </div>
          {liveView}
          {blocksPanel}
        </div>
      )}

      {blockFor && (
        <BlockDialog
          address={blockFor.address}
          context={blockFor.context}
          onClose={() => setBlockFor(undefined)}
          onBlocked={() => {
            blocks.refresh()
            refresh()
          }}
        />
      )}
    </Workspace>
  )
}
