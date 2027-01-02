"use client"

import { PageViewsWaiting } from "@/components/page-views"
import { StaleNotice } from "@/components/stale"
import { useState } from "react"
import Link from "@/components/link"
import { useParams, useRouter } from "next/navigation"
import { DesktopDevice, Location, Pencil, Trash } from "@/components/icons"
import { del, get } from "@/lib/api"
import { currentRow, editCurrent, type CurrentRow } from "@/lib/current-row"
import { bytes, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { decodeSegment } from "@/lib/route-params"
import type { VPNView, WGInterface, WGPeer } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { Fact } from "@/components/fact-line"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { InOut } from "@/components/in-out"
import { Detail, DetailList } from "@/components/detail-list"
import { TRANSFER_TOTALS } from "@/components/network/reading-layout"
import { MonoValue } from "@/components/wire/mono-value"
import { LoadingRows } from "@/components/loading"
import { Page, PageContext } from "@/components/page"
import { GroupSection } from "@/components/network/group-section"
import { Panel, PanelBody } from "@/components/panel"
import { EmptyState, ErrorState, NeedsAdmin, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { useConfirm } from "@/components/confirm-dialog"
import type { Verb } from "@/components/verbs"
import { useHubSession } from "@/components/network/hub-session"

import { ClientConfig } from "./client-config"
import { CONFIG_ROW, EditPeer, KillSwitchFile, SiteVerify } from "./peer-actions"
import { PeerHistory, PeerTraffic, useHistory } from "./record"
import { handshakeReading, killSwitchOffered, type HistoryWindow } from "./record-logic"
import { IdentitySkeleton } from "./tunnel-identity"
import { findingSentence } from "./tunnel-peers"
import { PEER_TABS, findPeer, peerFindings, tunnelHref, type PeerTab } from "./tunnel-reading"

const LABEL: Record<PeerTab, string> = {
  overview: "Overview",
  traffic: "Traffic",
  history: "History",
}

/**
 * One WireGuard peer, as a place of its own.
 *
 * It was a sheet over its tunnel until 0.9.22: whether it is connected, its
 * configuration and QR code, its traffic, budget and history, and its edit
 * and removal, all in a drawer's width over a picture nobody could read
 * behind it, and with no address to send anybody. A peer is a destination
 * with a way back to its tunnel now, on the shape a tunnel has
 * (`tunnel-page`): the line it opens on with its verbs, its views in the
 * address (`?tab=`), and the full width for the selected peer.
 *
 * Editing stays a small dialog over the page; removing it is a destructive
 * route and asks first.
 */
export function PeerPage() {
  const params = useParams<{ tunnel: string; peer: string }>()
  const router = useRouter()
  const { can } = useAuth()
  const admin = can("system.admin")
  const tunnelName = decodeSegment(params.tunnel)
  const segment = decodeSegment(params.peer)
  const [tab, setTab] = useDetailTab(PEER_TABS, { remember: "network.vpn.peer.tab" })

  const vpn = usePoll<VPNView>((signal) => get("/network/vpn", undefined, signal), 10_000, [], {
    enabled: admin,
  })
  const tunnel = vpn.data?.wireguard.interfaces.find((t) => t.name === tunnelName)
  const peer = findPeer(tunnel?.peers ?? [], segment)
  const current = currentRow(
    vpn,
    (answer) => answer.wireguard.interfaces.find((t) => t.name === tunnelName)?.peers,
    (one) => one.publicKey,
  )
  const back = { href: tunnelHref(tunnelName), label: tunnelName }
  const name = peer ? peer.name || peer.address : segment

  if (!admin) {
    return (
      <Page>
        <PageContext back={back} title={name} />
        <NeedsAdmin
          what="VPN"
          why="Tunnel peers and their client configurations are visible to administrators."
        />
      </Page>
    )
  }

  return (
    <DetailPage
      name="Peer"
      stateKey="network.vpn.peer"
      refresh={vpn.refresh}
      back={back}
      title={name}
      identity={
        tunnel && peer ? (
          <PeerIdentity
            tunnel={tunnel}
            peer={peer}
            current={current}
            onChanged={vpn.refresh}
            onRemoved={() => {
              vpn.refresh()
              router.push(tunnelHref(tunnelName))
            }}
          />
        ) : (
          !vpn.data && !vpn.error && <IdentitySkeleton mark="wireguard" />
        )
      }
    >
      {vpn.data && (
        <StaleNotice
          reading="network state"
          error={vpn.error}
          refresh={vpn.refresh}
          lastSuccess={vpn.lastSuccess}
        />
      )}
      {!vpn.data ? (
        vpn.error ? (
          <ErrorState error={vpn.error} onRetry={vpn.refresh} retryable />
        ) : (
          <PageViewsWaiting>
            <LoadingRows />
          </PageViewsWaiting>
        )
      ) : !tunnel || !peer ? (
        <EmptyState
          icon={DesktopDevice}
          title={tunnel ? `No such peer on ${tunnelName}` : `No tunnel named ${tunnelName}`}
          description={
            tunnel
              ? "It was removed, or the link names a peer this tunnel never had. Pick another from the list."
              : "It was removed, or the name in the link is misspelt."
          }
          action={
            <Link
              href={tunnel ? tunnelHref(tunnelName) : "/network/vpn"}
              className="rounded-sm text-body font-medium underline-offset-2 focus-ring hover:underline"
            >
              {tunnel ? `Back to ${tunnelName}` : "Back to the VPN"}
            </Link>
          }
        />
      ) : (
        <PeerViews
          // A peer's readings and its shown configuration are its own.
          key={peer.publicKey}
          tunnel={tunnel}
          peer={peer}
          tab={tab}
          setTab={setTab}
          onChanged={vpn.refresh}
        />
      )}
    </DetailPage>
  )
}

/**
 * The line a peer opens on: what it is, its name, whether it is connected and
 * what needs a look, then its address, where it dials from and what it has
 * moved. Edit is the one command; Remove is behind `⋯`, a destructive route
 * offered only to an account that may use one. A session opened through Just
 * Hub is refused an edit, so none is offered.
 */
function PeerIdentity({
  tunnel,
  peer,
  current,
  onChanged,
  onRemoved,
}: {
  tunnel: WGInterface
  peer: WGPeer
  current: CurrentRow<WGPeer>
  onChanged: () => void
  onRemoved: () => void
}) {
  const { can } = useAuth()
  const hub = useHubSession()
  const { confirm, dialog } = useConfirm({ refresh: onChanged }, peer.hasConfig)
  const [editing, setEditing] = useState<WGPeer>()
  const handshake = handshakeReading(peer)
  const findings = peerFindings(tunnel, peer).length
  const made = peer.id > 0 && tunnel.managed
  const name = peer.name || peer.address
  const moved = peer.rxBytes + peer.txBytes
  const base = `/network/vpn/wireguard/${encodeURIComponent(tunnel.name)}/peers/${peer.id}`
  const remove = () =>
    confirm((hasConfig) => ({
      title: `Remove ${name}`,
      confirmLabel: "Remove",
      description: (
        <p>
          Its key stops working now. The device or site is cut off from {tunnel.name} until it is
          added again with a new one.
          {hasConfig && " To delete only the saved configuration, forget the saved copy."}
        </p>
      ),
      action: async () => {
        await del(base)
        notify.success(`${name} removed`)
        onRemoved()
      },
    }))
  const verbs: Verb[] = []
  if (made && !hub)
    verbs.push({
      key: "edit",
      label: "Edit",
      icon: Pencil,
      inline: true,
      run: () => void editCurrent(current, peer, setEditing),
    })
  // Removing a peer is a destructive route.
  if (made && can("destructive"))
    verbs.push({ key: "remove", label: "Remove", icon: Trash, danger: true, run: remove })

  return (
    <>
      <IdentityHeader
        label={`About ${name}`}
        slot="peer-identity"
        fallback={peer.kind === "site" ? Location : DesktopDevice}
        className="animate-rise"
        title={<span className={peer.name ? "truncate" : "truncate font-id"}>{name}</span>}
        state={
          <>
            <Status tone={handshake.tone} label={handshake.label} />
            {peer.quota?.state === "exceeded" ? (
              <Status tone="warning" label="Over budget" />
            ) : (
              findings > 0 && (
                <Status tone="warning" label={findings === 1 ? "Needs a look" : "Need a look"} />
              )
            )}
          </>
        }
        facts={
          <>
            <Fact>
              a {peer.kind === "site" ? "site" : "device"} on{" "}
              <span className="font-id">{tunnel.name}</span>
            </Fact>
            <Fact mono className="truncate">
              {peer.address}
            </Fact>
            {peer.endpoint && (
              <Fact mono className="truncate">
                from {peer.endpoint}
              </Fact>
            )}
            {moved > 0 && <Fact className="numeric">moved {bytes(moved)}</Fact>}
            {!made && <Fact>written by hand, read and never changed here</Fact>}
          </>
        }
        {...IdentityVerbs({ verbs, name })}
      />
      {editing && (
        <EditPeer
          tunnel={tunnel}
          peer={editing}
          open
          onOpenChange={() => setEditing(undefined)}
          onChanged={onChanged}
        />
      )}
      {dialog}
    </>
  )
}

/** The list of a peer's views and the one on screen. */
function PeerViews({
  tunnel,
  peer,
  tab,
  setTab,
  onChanged,
}: {
  tunnel: WGInterface
  peer: WGPeer
  tab: PeerTab
  setTab: (next: string) => void
  onChanged: () => void
}) {
  const [span, setSpan] = useState<HistoryWindow>("24h")
  const history = useHistory(tunnel.name, peer.publicKey, span)
  const name = peer.name || peer.address
  const counts: Partial<Record<PeerTab, number>> = { history: history.data?.events?.length }
  return (
    <Tabs pageViews value={tab} onValueChange={setTab}>
      <ViewTabList
        label={`Views of ${name}`}
        views={PEER_TABS.map((key) => ({ key, label: LABEL[key], count: counts[key] }))}
        value={tab}
      />
      <TabsContent value="overview">
        {tab === "overview" && <PeerOverview tunnel={tunnel} peer={peer} onChanged={onChanged} />}
      </TabsContent>
      <TabsContent value="traffic">
        {tab === "traffic" && (
          <PeerTraffic
            tunnel={tunnel}
            peer={peer}
            history={history}
            span={span}
            onSpan={setSpan}
            onChanged={onChanged}
          />
        )}
      </TabsContent>
      <TabsContent value="history">
        {tab === "history" && <PeerHistory peer={peer} history={history} />}
      </TabsContent>
    </Tabs>
  )
}

/**
 * What needs a look, the peer's facts, and its configuration — shown again
 * from the sealed copy, or forgotten once the device has it. Forgetting the
 * copy is not revoking the peer: its key keeps working until the peer is
 * removed. Under that, a full-tunnel device's kill-switch file and a site's
 * end-to-end check.
 */
function PeerOverview({
  tunnel,
  peer,
  onChanged,
}: {
  tunnel: WGInterface
  peer: WGPeer
  onChanged: () => void
}) {
  const { can } = useAuth()
  // A session opened through Just Hub is refused the configuration, which
  // holds the peer's key: it is not offered.
  const hub = useHubSession()
  const { confirm, dialog } = useConfirm({ refresh: onChanged })
  const [config, setConfig] = useState<{ config: string; qr: string }>()
  const [loading, setLoading] = useState(false)
  const made = peer.id > 0 && tunnel.managed
  // Forgetting the saved copy is a destructive route.
  const destructive = can("destructive")
  const findings = peerFindings(tunnel, peer)
  const name = peer.name || peer.address
  const base = `/network/vpn/wireguard/${encodeURIComponent(tunnel.name)}/peers/${peer.id}`
  const show = async () => {
    setLoading(true)
    try {
      setConfig(await get<{ name: string; config: string; qr: string }>(`${base}/config`))
    } catch (err) {
      notify.error("The configuration could not be shown", err)
    } finally {
      setLoading(false)
    }
  }
  const forget = () =>
    confirm({
      title: `Forget ${peer.name}'s saved copy`,
      confirmLabel: "Forget",
      description: (
        <p>
          This does not revoke {peer.name}: its key keeps working, and only the copy kept here goes,
          so its QR code cannot be shown again. To cut it off, remove the peer instead.
        </p>
      ),
      action: async () => {
        await del(`${base}/config`)
        setConfig(undefined)
        notify.success("Configuration forgotten")
        onChanged()
      },
    })
  return (
    <div className="@container/totals mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-6">
      {findings.length > 0 && (
        <Notice tone="warning" title={findings.length === 1 ? "Needs a look" : "Need a look"}>
          <ul className="space-y-1" aria-label={`${name} findings`}>
            {findings.map((finding) => (
              <li key={finding.kind}>{findingSentence(finding)}</li>
            ))}
          </ul>
        </Notice>
      )}
      <Panel framed>
        <PanelBody>
          <DetailList stackOnNarrow>
            <Detail label="Kind">{peer.kind === "site" ? "Site" : "Device"}</Detail>
            <Detail label="Address">
              <span className="font-id">{peer.address}</span>
            </Detail>
            {peer.address6 && (
              <Detail label="IPv6 address">
                <MonoValue value={peer.address6} />
              </Detail>
            )}
            <Detail label="Routes to it">
              <span className="font-id">{peer.allowedIps.join(", ") || "—"}</span>
            </Detail>
            <Detail label="Last handshake">
              {peer.latestHandshake
                ? relativeTime(new Date(peer.latestHandshake * 1000).toISOString())
                : "never"}
            </Detail>
            {peer.endpoint && (
              <Detail label="Connects from">
                <MonoValue value={peer.endpoint} />
              </Detail>
            )}
            <Detail label="Moved">
              <InOut rx={peer.rxBytes} tx={peer.txBytes} unit="bytes" className={TRANSFER_TOTALS} />
            </Detail>
            <Detail label="Public key">
              <span className="font-mono wrap-anywhere">{peer.publicKey}</span>
            </Detail>
          </DetailList>
        </PanelBody>
      </Panel>

      <GroupSection
        aria-label="Configuration"
        title="Configuration"
        flush
        bodyClassName="divide-y divide-hairline px-5"
      >
        {peer.id === 0 ? (
          <p className="py-4 text-hint text-muted-foreground">
            This peer is in the tunnel&rsquo;s own file; its configuration was never kept here.
          </p>
        ) : config ? (
          <div className="py-5">
            <ClientConfig name={peer.name} config={config.config} qr={config.qr} />
          </div>
        ) : peer.hasConfig ? (
          <div className={CONFIG_ROW}>
            <div className="min-w-0 space-y-2">
              {hub && (
                <p className="text-hint text-muted-foreground">
                  Its configuration holds its key, and is shown to a session signed in on this
                  server itself.
                </p>
              )}
              {destructive && (
                <p className="text-hint text-muted-foreground">
                  Forgetting deletes only the saved copy. Removing {name} revokes its key and
                  disconnects it.
                </p>
              )}
            </div>
            <div className="flex max-w-full shrink-0 flex-wrap gap-2">
              {!hub && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void show()}
                  pending={loading}
                  disabled={loading}
                >
                  Show QR code
                </Button>
              )}
              {destructive && (
                <Button
                  size="sm"
                  variant="danger"
                  className="h-auto min-h-(--control-h) max-w-full py-1 text-balance whitespace-normal"
                  onClick={forget}
                >
                  Forget the saved copy
                </Button>
              )}
            </div>
          </div>
        ) : (
          <p className="py-4 text-hint text-muted-foreground">
            Its saved copy was forgotten here; the peer still has its own and stays connected until
            it is removed.
          </p>
        )}
        {made && !hub && peer.hasConfig && killSwitchOffered(peer) && (
          <KillSwitchFile tunnel={tunnel} peer={peer} />
        )}
      </GroupSection>
      {made && peer.kind === "site" && <SiteVerify tunnel={tunnel} peer={peer} />}
      {dialog}
    </div>
  )
}
