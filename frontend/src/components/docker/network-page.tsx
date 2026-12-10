"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { Fact } from "@/components/fact-line"
import { Copy, Layers, Linked, NetworkDevice, Servers, Trash } from "@/components/icons"
import { ApiError, get, post } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { membersKnown, type NetworkChangePreview } from "@/lib/docker-networks"
import { notify } from "@/lib/toast"
import type { DockerNetwork, NetworkDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { useDetailTab } from "@/components/detail-page"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import { ProductLogo } from "@/components/product-logo"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import { Tag } from "@/components/tag"
import { VerbMenu, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { Cidr } from "@/components/address"
import { linkGlyph } from "@/components/network/marks"
import { NetworkChangeDialog } from "@/components/docker/network-conflicts"
import { AttachDialog, RemoveNetworkDialog } from "@/components/docker/network-dialogs"
import { useContainersLive } from "@/components/docker/network-live"
import { type NetworkRate } from "@/components/docker/network-band"
import { useLiveTraffic } from "@/components/network/use-live-traffic"
import { NetworkMembers, NetworkReadings } from "@/components/docker/network-views"
import { NetworkConfigurationTab } from "@/components/docker/network-configuration"
import {
  attachRefusal,
  findNetwork,
  isSystem,
  memberReadings,
  networkHref,
  networkOwner,
  networkStanding,
  removeRefusal,
  type MemberReading,
} from "@/components/docker/networks"
import { decodeSegment } from "@/lib/route-params"

/**
 * Every view a network's page has, in the strip's order. `inspect` is not
 * drawn: it is a view of Configuration, as a container's is, so an address
 * that names it lands there.
 */
const VIEWS = ["overview", "members", "configuration", "inspect"] as const
type View = (typeof VIEWS)[number]

/** The page's gutter, said once for the head, the strip and the reading view. */
const GUTTER = "px-(--page-inset) [--page-inset:1.25rem] md:[--page-inset:2rem]"

/**
 * A workbench view's box (Members, Configuration): a surface to work in
 * rather than a page to read, so it runs to the sheet's edges with the
 * window's height under the strip's hairline, draws no frame of its own and
 * owns its scrolling (`recipes/workbench.md`).
 */
const WORKBENCH_PANE = "flex min-h-0 flex-1 flex-col bg-card"

/**
 * One network, as a place of its own.
 *
 * It was a `SidePanel` over the Networks table until 0.8.7, then a page with
 * the table beside it from `xl` as a rail and an Alt+↑/↓ walk. The rail went
 * on 10 Dec 2026 as the container page's had (8 Dec, "no need for it"): the
 * page is the network, its head and its views, the whole width of the sheet,
 * and the list is one press back. The walk went with the rail, since it walked
 * an order nothing on the page showed any more.
 *
 * The head is the way back, then the network's line: the mark of what carries
 * it, its name and where it stands, the facts that are not the expected
 * answer, Attach and `⋯`. Under it the views, in the address as `?tab=`. The
 * Overview is read in the page's gutter; Members and Configuration are
 * workbenches that run to the sheet's edges, so a long list of members or an
 * inspect document gets the window rather than a box in it.
 *
 * The address names the network, and an id opens it too (the Engine resolves
 * either): a deployment's removal plan and the old sheet's `?network=` name
 * one by id, and the address is put right once the name is known.
 */
export function NetworkPage() {
  const params = useParams<{ name: string }>()
  const key = decodeSegment(params.name)
  const refresh = useRef<() => void>(() => {})
  const onRefresh = useCallback((run: () => void) => {
    refresh.current = run
  }, [])
  return (
    <Workspace
      name="Network"
      stateKey="docker.network.page"
      refresh={() => refresh.current()}
      search={false}
      rows={false}
    >
      <Page fill="workspace">
        <NetworkBody key={key} address={key} onRefresh={onRefresh} />
      </Page>
    </Workspace>
  )
}

/** How often the list is read, for who is on the network now and where it stands. */
const POLL = 10_000

function NetworkBody({
  address,
  onRefresh,
}: {
  /** What the address names the network by: its name, or its id. */
  address: string
  /** Hands the page what its refresh key reads again. */
  onRefresh: (run: () => void) => void
}) {
  const router = useRouter()
  const search = useSearchParams()
  const { can } = useAuth()
  // Which view a network opens on: the one asked for by the address, else
  // the one last left.
  const [asked, setTab] = useDetailTab(VIEWS, { remember: "docker.network.tab" })
  const tab: Exclude<View, "inspect"> = asked === "inspect" ? "configuration" : asked
  // The view the page was left on is the one it opens on, and the address
  // says so: a link copied from it opens where the reader is.
  const requested = search.get("tab")
  useEffect(() => {
    if (requested || asked === "overview") return
    const url = new URL(window.location.href)
    url.searchParams.set("tab", asked)
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  }, [requested, asked])

  const list = usePoll(
    (signal) => get<DockerNetwork[]>("/docker/networks/", undefined, signal),
    POLL,
  )
  const listed = findNetwork(list.data ?? [], address)
  const listRead = list.data !== undefined
  const live = useContainersLive()

  const [attaching, setAttaching] = useState(false)
  const [detaching, setDetaching] = useState<MemberReading | null>(null)
  const [removing, setRemoving] = useState<DockerNetwork | null>(null)

  const inspect = usePoll<NetworkDetail>(
    (signal) =>
      get<NetworkDetail>(`/docker/networks/${encodeURIComponent(address)}`, undefined, signal),
    // Read once, and again when the list says its members changed: each read
    // inspects every member for its names, which on a busy default bridge is
    // forty calls to the daemon.
    0,
    [address],
  )
  const detail = inspect.data
  const refreshInspect = inspect.refresh
  const signature = listed?.usedBy.join("\n")
  const seen = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (signature === undefined) return
    const before = seen.current
    seen.current = signature
    if (before !== undefined && before !== signature) refreshInspect()
  }, [signature, refreshInspect])
  // A network the list has dropped is asked for once more, so one removed
  // while this page is open is found gone rather than drawn as it was.
  const wasListed = useRef(false)
  useEffect(() => {
    if (listRead && !listed && wasListed.current) refreshInspect()
    wasListed.current = Boolean(listed)
  }, [listRead, listed, refreshInspect])

  // The list is read every ten seconds and the inspect once, so who is on it
  // and where it stands are the list's where it has the network.
  const network: DockerNetwork | undefined = listed ?? detail
  const members = useMemo(
    () =>
      network
        ? memberReadings(
            { name: network.name, endpoints: listed?.endpoints, members: detail?.members },
            live.byId,
          )
        : [],
    [network, listed?.endpoints, detail?.members, live.byId],
  )

  const traffic = useLiveTraffic(tab === "overview")
  const bridge = useMemo<NetworkRate | undefined>(() => {
    const points = network?.bridge ? traffic.series[network.bridge] : undefined
    const newest = points?.at(-1)
    if (!network || !points || !newest) return undefined
    return { network, rx: newest.rx, tx: newest.tx, points: points.slice(-60) }
  }, [network, traffic.series])

  const refreshList = list.refresh
  const changed = useCallback(() => {
    refreshInspect()
    refreshList()
  }, [refreshInspect, refreshList])
  useEffect(() => onRefresh(changed), [onRefresh, changed])

  // An address that names the network by id is put right once its name is
  // known, so the address a reader copies is the one the list links to.
  const name = network?.name
  useEffect(() => {
    if (!name || name === address) return
    const url = new URL(window.location.href)
    window.history.replaceState(null, "", `${networkHref(name)}${url.search}`)
  }, [name, address])

  // Whether this page has ever had its network, so one removed while it is
  // open goes back to the list and a bad address says so.
  const loaded = useRef(false)
  const missing = inspect.error instanceof ApiError && inspect.error.status === 404
  const gone = missing && (listRead || list.error !== undefined) && !listed
  useEffect(() => {
    if (network) loaded.current = true
    if (gone && loaded.current) router.replace("/docker/networks")
  }, [network, gone, router])

  const failed = !network && (gone || (inspect.error && !missing && (listRead || list.error)))
  const running = live.listed
    ? members.filter((member) => member.state === "running").length
    : undefined
  const refusal = network ? attachRefusal(network) : undefined
  const canAttach = Boolean(network) && can("service.control") && !refusal
  const canDetach = Boolean(network) && can("service.control") && !isSystem(network!)

  const views = [
    { key: "overview", label: "Overview" },
    {
      key: "members",
      label: "Members",
      count: network && membersKnown(network) && members.length > 0 ? members.length : undefined,
    },
    { key: "configuration", label: "Configuration" },
  ]
  const reading = (view: View) =>
    cn("min-h-0 flex-1 overflow-y-auto", tab === view && "animate-rise")

  return (
    <>
      <div className={cn("flex min-w-0 shrink-0 flex-col gap-4 pt-5 md:pt-6", GUTTER)}>
        {/* The way back and the shortcuts' `?`, as every detail page opens. */}
        <PageContext
          back={{ href: "/docker/networks", label: "Networks" }}
          title={network?.name ?? "Network"}
          actions={
            <span className="flex items-center max-sm:hidden">
              <WorkspaceHelp />
            </span>
          }
        />
        {network ? (
          <NetworkHead
            network={network}
            running={running}
            canAttach={canAttach}
            onAttach={() => setAttaching(true)}
            onRemove={() => setRemoving(network)}
          />
        ) : failed ? null : (
          <NetworkHeadWaiting address={address} />
        )}
      </div>

      {failed ? (
        <div className={cn("py-6", GUTTER)}>
          {gone ? (
            <EmptyState
              icon={NetworkDevice}
              title={`No network named ${address.length > 40 ? `${address.slice(0, 12)}…` : address}`}
              description="A compose project takes its networks down with it, and a prune removes the ones nothing is on."
              action={
                <Button size="sm" asChild>
                  <Link href="/docker/networks">Back to the networks</Link>
                </Button>
              }
            />
          ) : (
            <ErrorState error={inspect.error!} onRetry={changed} />
          )}
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <ViewTabList
            label={`Views of ${network?.name ?? "the network"}`}
            views={views}
            value={tab}
            className={cn("mt-3", GUTTER)}
          />

          <TabsContent value="overview" className={reading("overview")}>
            <div className={cn("mx-auto w-full max-w-[1440px] py-6 md:py-8", GUTTER)}>
              <NetworkReadings
                network={network}
                members={members}
                bridge={bridge}
                loading={!network}
              />
            </div>
          </TabsContent>

          {/* The workbenches: the window's height, the sheet's edges. */}
          <TabsContent value="members" className={WORKBENCH_PANE}>
            {tab === "members" && !network && <PaneWaiting />}
            {tab === "members" && network && (
              <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
                <NetworkMembers
                  network={network}
                  members={members}
                  detailed={detail !== undefined}
                  membersError={detail?.membersError}
                  traffic={live.traffic}
                  containers={live.byId}
                  canDetach={canDetach}
                  canAttach={canAttach}
                  onAttach={() => setAttaching(true)}
                  onDetach={setDetaching}
                />
              </div>
            )}
          </TabsContent>

          <TabsContent value="configuration" className={WORKBENCH_PANE}>
            {tab === "configuration" && !network && <PaneWaiting />}
            {tab === "configuration" && network && (
              <NetworkConfigurationTab
                network={network}
                detail={detail}
                initialView={asked === "inspect" ? "inspect" : "settings"}
              />
            )}
          </TabsContent>
        </Tabs>
      )}

      {network && (
        <>
          <AttachDialog
            open={attaching}
            networkId={network.id}
            networkName={network.name}
            onOpenChange={setAttaching}
            onAttached={changed}
            attached={new Set(members.map((member) => member.id))}
          />
          <NetworkChangeDialog
            open={detaching !== null}
            onOpenChange={(open) => !open && setDetaching(null)}
            target={`${network.id}:${detaching?.id ?? ""}`}
            title={`Detach ${detaching?.name ?? ""}`}
            description={`What detaching ${detaching?.name ?? "the container"} from ${network.name} disturbs, read before it happens.`}
            intro={
              <p className="text-body">
                <b>{detaching?.name}</b> leaves <b>{network.name}</b> now. Connections open over it
                are cut; attaching it again puts it back.
              </p>
            }
            confirmLabel="Detach"
            emptyLabel="Nothing else on this network reaches it, and it keeps its other networks."
            load={(signal) =>
              get<NetworkChangePreview>(
                `/docker/networks/${encodeURIComponent(network.id)}/disconnect`,
                { container: detaching?.id ?? "" },
                signal,
              )
            }
            onConfirm={async () => {
              await post(`/docker/networks/${encodeURIComponent(network.id)}/disconnect`, {
                container: detaching?.id,
              })
              notify.success(`${detaching?.name} left ${network.name}`)
              changed()
            }}
          />
          <RemoveNetworkDialog
            network={removing}
            onOpenChange={(open) => !open && setRemoving(null)}
            onRemoved={() => router.replace("/docker/networks")}
          />
        </>
      )}
    </>
  )
}

/** A workbench's place while the network is read: its strip's height, then rows. */
function PaneWaiting() {
  return (
    <div aria-busy className="flex min-h-0 flex-1 flex-col">
      <div className="h-11 shrink-0 border-b border-hairline" />
      <div className="px-4 pt-4 md:px-6">
        <LoadingRows rows={4} />
      </div>
    </div>
  )
}

/**
 * The network's line before it is read. The name is in the address, so it is
 * drawn where it will stand; an id is not a name, and says it is reading.
 */
function NetworkHeadWaiting({ address }: { address: string }) {
  return (
    <IdentityHeader
      slot="network-identity"
      className="border-b-0 pb-0"
      loading
      logo={<Skeleton className="size-12 shrink-0 rounded-xl" />}
      title={
        /^[0-9a-f]{64}$/.test(address) ? (
          <TextShimmer>Reading the network…</TextShimmer>
        ) : (
          <span className="truncate">{address}</span>
        )
      }
      state
      command
    />
  )
}

/**
 * The line the page opens on, as a container's: the network as what carries
 * it — Docker's mark for a bridge, the kind of device otherwise — its name,
 * where it stands, and after them only the facts that are not the expected
 * answer (10 Dec 2026, as the container's of 8 Dec): who made it, its driver
 * where it is not a bridge, and its subnet. How many are on it is the Members
 * view's count; its id is Copy ID in the ⋯.
 *
 * Attach is its one command; the rest are behind `⋯`, Remove with the reason
 * where Docker would refuse.
 */
function NetworkHead({
  network,
  running,
  canAttach,
  onAttach,
  onRemove,
}: {
  network: DockerNetwork
  /** How many of its members run; undefined until the containers socket has answered. */
  running?: number
  canAttach: boolean
  onAttach: () => void
  onRemove: () => void
}) {
  const router = useRouter()
  const { can } = useAuth()
  const owner = networkOwner(network)
  const standing = networkStanding(network, running)
  const refusal = attachRefusal(network)
  const blocked = removeRefusal(network)
  const [first, ...more] = network.subnets
  const bridged = network.driver === "bridge" || network.driver === "overlay"
  const project = owner.kind === "compose" ? owner.project : undefined

  const verbs: Verb[] = []
  if (canAttach) {
    verbs.push({
      key: "attach",
      label: "Attach a container",
      short: "Attach",
      icon: Linked,
      inline: true,
      run: onAttach,
    })
  } else if (can("service.control") && refusal?.reason) {
    verbs.push({
      key: "attach",
      label: refusal.reason,
      icon: Linked,
      disabled: true,
      run: () => undefined,
    })
  }
  if (project) {
    verbs.push({
      key: "stack",
      label: "Open stack",
      icon: Layers,
      href: `/docker/stacks/${encodeURIComponent(project)}`,
      internal: true,
      run: () => router.push(`/docker/stacks/${encodeURIComponent(project)}`),
    })
  }
  verbs.push(
    {
      key: "copy-name",
      label: "Copy name",
      icon: Copy,
      run: () => void copyText(network.name, "Name copied"),
    },
    {
      key: "copy-id",
      label: "Copy ID",
      icon: Copy,
      run: () => void copyText(network.id, "ID copied"),
    },
  )
  if (can("destructive")) {
    verbs.push({
      key: "remove",
      label: blocked ?? "Remove",
      icon: Trash,
      danger: !blocked,
      disabled: blocked !== undefined,
      run: onRemove,
    })
  }

  return (
    <IdentityHeader
      slot="network-identity"
      label={`About ${network.name}`}
      // The views strip under it draws the rule, so the line draws none of its own.
      className="animate-rise border-b-0 pb-0"
      logo={
        <ProductLogo
          id={bridged ? "docker" : undefined}
          fallback={network.driver === "host" ? Servers : linkGlyph(network.driver)}
          className="size-12 rounded-xl [&_img]:size-7 [&_svg]:size-6"
        />
      }
      title={network.name}
      state={
        <span className="inline-flex min-w-0 items-baseline gap-2">
          <Status tone={standing.tone} label={standing.label} announce="Network state" />
          {network.internal && (
            <Tag title="Containers on it reach each other and nothing beyond">no internet</Tag>
          )}
          {network.ipv6 && <Tag>IPv6</Tag>}
        </span>
      }
      facts={
        <>
          {project ? (
            <Fact>
              <Link
                href={`/docker/stacks/${encodeURIComponent(project)}`}
                title={`Made by the compose project ${project}`}
                className="inline-flex min-w-0 items-center rounded-sm focus-ring hover:text-foreground hover:underline"
              >
                <span className="truncate">{project}</span>
              </Link>
            </Fact>
          ) : (
            owner.kind !== "docker" && <Fact>{owner.label}</Fact>
          )}
          {network.driver !== "bridge" && (
            <Fact>{network.driver === "null" ? "no network" : network.driver}</Fact>
          )}
          {first && (
            <Fact>
              <span
                className="inline-flex items-center gap-1.5 align-top"
                title={network.subnets.join(", ")}
              >
                <Cidr cidr={first} className="text-foreground" />
                {more.length > 0 && <span className="numeric">+{more.length}</span>}
              </span>
            </Fact>
          )}
        </>
      }
      {...(verbs.some((verb) => verb.inline)
        ? IdentityVerbs({ verbs, name: network.name })
        : { menu: <VerbMenu verbs={verbs} label={`More actions for ${network.name}`} /> })}
    />
  )
}
