"use client"

import { StaleNotice } from "@/components/stale"
import { useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { Box, Cross, NetworkDevice, Plus, Trash } from "@/components/icons"
import { useAuth } from "@/hooks/use-auth"
import { useHost } from "@/hooks/use-metrics"
import { usePoll } from "@/hooks/use-poll"
import { Fact } from "@/components/fact-line"
import { Page, PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelFooter, PanelHeader, PanelToolbar } from "@/components/panel"
import { FilterChoices } from "@/components/filter-choices"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { Status, StatusDot } from "@/components/status-dot"
import { ListToolbar } from "@/components/toolbar"
import { Button } from "@/components/ui/button"
import { VerbMenu } from "@/components/verbs"
import { Workspace } from "@/components/workspace/workspace"

import { useLiveTraffic } from "@/components/network/use-live-traffic"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import type { DockerNetwork, DockerNetworkingInfo } from "@/lib/types"
import { cn } from "@/lib/utils"
import { membersKnown } from "@/lib/docker-networks"
import { useSessionState } from "@/lib/view-state"
import { DockerIdentity, VerdictButton } from "@/components/docker/docker-identity"
import { NetworkRows, type NetworkRate } from "@/components/docker/network-table"
import { ContainerNetworkRows, type Placement } from "@/components/docker/network-members"
import { useContainersLive, useMemberCounts } from "@/components/docker/network-live"
import { AttachDialog, PruneDialog, RemoveNetworkDialog } from "@/components/docker/network-dialogs"
import { NewNetworkDialog } from "@/components/docker/network-create"
import {
  NETWORK_FILTER_KEYS,
  OWNER_KINDS,
  addressPlan,
  endpointsByContainer,
  filterNetworks,
  isUnused,
  networkOrder,
  networkOwner,
  shelfLabel,
  shelfOf,
  type Shelf,
} from "@/components/docker/networks"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"

/** How often the list is read; each read is one network list and one container list. */
const POLL = 10_000

type Lens = "several" | "default" | "stopped" | ""

const LENSES: { value: Exclude<Lens, "">; label: string; title: string; tone?: "warning" }[] = [
  {
    value: "several",
    label: "On several networks",
    title: "The containers that join one network to another",
  },
  {
    value: "default",
    label: "Default bridge",
    title: "Reached only by address: the default bridge has no names",
    tone: "warning",
  },
  { value: "stopped", label: "Stopped", title: "Attached, and holding no address until started" },
]

/**
 * Docker's networks, who is on each, and what they are carrying.
 *
 * The engine first, as the identity line the Docker overview and Services
 * open on — Docker drawn as itself, its version, the host, how many networks
 * and how many containers on them, how much of the address pool is taken —
 * with the verdict at its right end: the
 * address pool nearly or wholly spent, which is what makes the next
 * `compose up` fail; the networks nothing is attached to, which hold a block
 * of that pool each and narrow the table to them when pressed; or that every
 * network is in use. Create network and Remove unused are the list's own
 * commands, in its toolbar. Creating takes the Engine's drivers into account
 * and a shared address plan's reservation by link; removing a network, one or
 * all the unused, first reads what it would disturb, as attaching and
 * detaching a container do, and where the container listing failed no network
 * is called unused or offered for removal.
 *
 * Then the networks as a table, each row with its subnet and what its bridge
 * is carrying, read every two seconds, and every container as a second table of where it sits — each network it is on
 * with its address, the names the others reach it by and its traffic — so
 * "can these two see each other" is answered by whether their rows name the
 * same network, each in its own colour. A network opens its own page (`network-page.tsx`), which was a
 * sheet over this table and its `?network=` until 0.8.7; a container its own.
 *
 * The page was a column of grey cards, each a name, a subnet and a count,
 * with the members one press away and nothing on it that moved. Its three
 * chips are the owner chips now, which count and narrow by who made each
 * network; the count of containers is each row's products and its running
 * share; the subnet is a column, and the pool it came from is a fact on the
 * opening line.
 *
 * Between the line and the tables there was a band of three bar readings
 * (Traffic, Addresses, Recent) until December 2026, when `BarReading` was
 * retired (#722): each network's traffic is its row's, the pool is the
 * line's fact, and who joined or left a network is Docker's Events page and
 * the network's own.
 */
export function Networks() {
  const router = useRouter()
  const { can } = useAuth()
  const host = useHost()
  const [creating, setCreating] = useState(false)
  const [attachTo, setAttachTo] = useState<DockerNetwork | null>(null)
  const [removing, setRemoving] = useState<DockerNetwork | null>(null)
  const [pruning, setPruning] = useState(false)
  // A shared address plan can hand its reservation to this form through the
  // URL; once the form is closed the link has been spent.
  const [dismissedReservation, setDismissedReservation] = useState("")
  const reservation = useSearchParams().get("ipamReservation") ?? ""
  const initialReservationId =
    /^[a-f0-9]{32}$/.test(reservation) &&
    can("system.admin") &&
    dismissedReservation !== reservation
      ? reservation
      : ""
  const onCreatingChange = (open: boolean) => {
    setCreating(open)
    if (!open && initialReservationId) setDismissedReservation(initialReservationId)
  }
  // Kept for the tab under keys a network's page reads too: its rail is this
  // table as it was left.
  const [query, setQuery] = useSessionState(NETWORK_FILTER_KEYS.query, "")
  const [rememberedShelf, setShelf] = useSessionState<string>(NETWORK_FILTER_KEYS.shelf, "")
  const shelf = shelfOf(rememberedShelf)
  const [lens, setLens] = useSessionState<Lens>("docker.networks.lens", "")
  const [onNetwork, setOnNetwork] = useSessionState<string>("docker.networks.on", "")
  const containersPanel = useRef<HTMLElement>(null)

  const list = usePoll(
    (signal) => get<DockerNetwork[]>("/docker/networks/", undefined, signal),
    POLL,
  )
  const info = usePoll(
    (signal) => get<DockerNetworkingInfo>("/docker/info", undefined, signal),
    300_000,
  )
  const traffic = useLiveTraffic()
  // Remembered for a network's page, whose waiting picture is drawn to it.
  useMemberCounts(list.data)

  const { listed, containers, byId: byContainer, traffic: containerTraffic } = useContainersLive()

  const networks = useMemo(() => [...(list.data ?? [])].sort(networkOrder), [list.data])
  const rates = useMemo(() => {
    const out = new Map<string, NetworkRate>()
    for (const network of networks) {
      const points = network.bridge ? traffic.series[network.bridge] : undefined
      const last = points?.at(-1)
      if (!points || !last) continue
      out.set(network.id, { network, rx: last.rx, tx: last.tx, points: points.slice(-60) })
    }
    return out
  }, [networks, traffic.series])
  // Docker's built-in pools are an answer only once `docker info` has said
  // no others are set; before that, or when it fails, the pools are unknown.
  // Nor is every block free before the list has said which networks hold them.
  const plan = useMemo(
    () => (info.data && list.data ? addressPlan(info.data, networks) : undefined),
    [info.data, list.data, networks],
  )

  const placements = useMemo(() => {
    const listed = endpointsByContainer(networks)
    const byName = new Map(networks.map((n) => [n.name, n]))
    const out = new Map<string, Placement[]>()
    for (const container of containers) {
      const known = listed.get(container.id) ?? []
      // A container the list has not caught up with yet still shows its
      // networks by name, without an address, rather than none.
      const names = new Set(known.map((k) => k.network.name))
      const extra = container.networks
        .filter((name) => !names.has(name) && byName.has(name))
        .map((name) => ({ network: byName.get(name)! }))
      out.set(container.id, [...known, ...extra])
    }
    return out
  }, [networks, containers])

  const counts = useMemo(() => {
    const kinds: Record<string, number> = { unused: 0 }
    for (const n of networks) {
      const kind = networkOwner(n).kind
      kinds[kind] = (kinds[kind] ?? 0) + 1
      if (isUnused(n)) kinds.unused++
    }
    return kinds
  }, [networks])
  const unused = networks.filter(isUnused)

  const visibleNetworks = useMemo(
    () => filterNetworks(networks, query, shelf),
    [networks, query, shelf],
  )

  const lensCounts = useMemo(() => {
    const out = { several: 0, default: 0, stopped: 0 }
    for (const c of containers) {
      const placed = placements.get(c.id) ?? []
      if (placed.filter((p) => p.network.driver !== "host").length > 1) out.several++
      if (placed.some((p) => p.network.name === "bridge")) out.default++
      if (c.state !== "running" && c.state !== "paused") out.stopped++
    }
    return out
  }, [containers, placements])
  const focused = networks.find((n) => n.id === onNetwork)
  const visibleContainers = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return containers.filter((c) => {
      const placed = placements.get(c.id) ?? []
      if (focused && !placed.some((p) => p.network.id === focused.id)) return false
      if (lens === "several" && placed.filter((p) => p.network.driver !== "host").length < 2) {
        return false
      }
      if (lens === "default" && !placed.some((p) => p.network.name === "bridge")) return false
      if (lens === "stopped" && (c.state === "running" || c.state === "paused")) return false
      if (!needle) return true
      return (
        c.name.toLowerCase().includes(needle) ||
        c.image.toLowerCase().includes(needle) ||
        (c.composeStack ?? "").toLowerCase().includes(needle) ||
        placed.some(
          (p) =>
            p.network.name.toLowerCase().includes(needle) ||
            (p.endpoint?.ipv4 ?? "").includes(needle) ||
            (p.endpoint?.ipv6 ?? "").toLowerCase().includes(needle),
        )
      )
    })
  }, [containers, placements, focused, lens, query])

  const showOn = (network: DockerNetwork) => {
    setOnNetwork(network.id === onNetwork ? "" : network.id)
    scrollIntoViewRespectingMotion(containersPanel.current)
  }

  const attached = new Set(networks.flatMap((n) => (n.endpoints ?? []).map((e) => e.container)))
  // A failed container listing leaves members unread, which is not none.
  const unread = networks.filter((n) => !membersKnown(n))
  const version = info.data?.ServerVersion
  const toolbar = (
    <NetworkToolbar
      total={list.data ? networks.length : undefined}
      query={query}
      onQuery={setQuery}
      counts={counts}
      shelf={shelf}
      onShelf={setShelf}
    />
  )

  return (
    <Workspace
      name="Networks"
      refresh={list.refresh}
      escape={() => {
        if (query) {
          setQuery("")
          return true
        }
        if (onNetwork) {
          setOnNetwork("")
          return true
        }
        if (lens) {
          setLens("")
          return true
        }
        if (shelf) {
          setShelf("")
          return true
        }
        return false
      }}
      commands={[
        {
          id: "unused",
          label: shelf === "unused" ? "Show every network" : "Show unused networks",
          run: () => setShelf(shelf === "unused" ? "" : "unused"),
        },
      ]}
    >
      <Page rise>
        <PageContext eyebrow="Docker" title="Networks" />

        {list.data && (
          <StaleNotice
            error={list.error}
            refresh={list.refresh}
            lastSuccess={list.lastSuccess}
            reading="Docker networks"
          />
        )}
        {unread.length > 0 && (
          <Notice title="Which containers use each network could not be read" tone="warning">
            Docker listed the networks but not the containers on them, so no network is shown as
            unused and none can be removed or pruned until a refresh reads them.
          </Notice>
        )}

        <DockerIdentity
          page="Networks"
          version={version}
          host={host?.hostname ? host : info.data?.Name ? { hostname: info.data.Name } : undefined}
          // Nothing before the list: the line is one line whatever it holds
          // (`oneLine`), and a fact that held it open drew a stray dot of its own.
          facts={
            list.data ? (
              <>
                {/* Short on a phone, where the line is one line and a fact
                    it has no room for is left off whole: the counts stay and
                    what they are counted against goes. */}
                <Fact className="numeric">
                  {plural(networks.length, "network")}
                  <span className="max-sm:hidden">
                    , {networks.length - (counts.docker ?? 0)} made here
                  </span>
                </Fact>
                <Fact className="numeric">
                  {unread.length > 0 ? (
                    "members unread"
                  ) : (
                    <>
                      {plural(attached.size, "container")}
                      <span className="max-sm:hidden"> on them</span>
                    </>
                  )}
                </Fact>
                {/* Left off a phone too: the verdict names the pool when it runs low. */}
                {plan && (
                  <Fact className="numeric max-sm:hidden" title={poolWords(plan)}>
                    {plan.used} of {plural(plan.total, "address block")} taken
                  </Fact>
                )}
                {/* The joiners are left off a phone, where the line would run
                    to a second one once the list landed and push the tables down. */}
                {lensCounts.several > 0 && (
                  <Fact className="numeric max-sm:hidden">
                    {lensCounts.several} joining two or more
                  </Fact>
                )}
              </>
            ) : undefined
          }
          state={
            // Not for a host that lists none: "every network in use" over
            // no networks is true and says nothing.
            list.data && networks.length > 0 ? (
              <Verdict
                plan={plan}
                unused={unused.length}
                unread={unread.length}
                pressed={shelf === "unused"}
                onUnused={() => setShelf(shelf === "unused" ? "" : "unused")}
              />
            ) : undefined
          }
          command={
            can("service.control") && (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="size-4" />
                Create network
              </Button>
            )
          }
          menu={
            can("destructive") &&
            unused.length > 0 && (
              <VerbMenu
                label="More actions for networks"
                verbs={[
                  {
                    key: "prune",
                    label: "Remove unused",
                    icon: Trash,
                    danger: true,
                    run: () => setPruning(true),
                  },
                ]}
              />
            )
          }
        />

        {list.loading && !list.data ? (
          // Keep the table's own frame and toolbar while Docker counts the networks.
          <Panel framed inert aria-busy>
            {toolbar}
            <PanelBody flush>
              <NetworkRows loading />
            </PanelBody>
          </Panel>
        ) : list.error && !list.data ? (
          <ErrorState error={list.error} />
        ) : (
          <>
            {/* Framed, because it is a table: the grid owns a scroll region and
            the edge is what says so (§2). Everything above it stays plain. */}
            <Panel
              // Framed: a table: the frame is the edge of its scroll (§2).
              framed
            >
              {toolbar}
              <PanelBody flush>
                {networks.length === 0 ? (
                  <EmptyState
                    icon={NetworkDevice}
                    title="No networks"
                    description="Docker has not reported even its own three."
                    className="my-4"
                  />
                ) : visibleNetworks.length === 0 ? (
                  <EmptyState
                    icon={NetworkDevice}
                    title="No networks match"
                    description="Clear the search, or pick a different kind."
                    className="my-4"
                    action={
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setQuery("")
                          setShelf("")
                        }}
                      >
                        Clear filters
                      </Button>
                    }
                  />
                ) : (
                  <NetworkRows
                    key={`${shelf}\u0000${query}`}
                    rows={visibleNetworks}
                    rates={rates}
                    containers={byContainer}
                    onAttach={setAttachTo}
                    onRemove={setRemoving}
                  />
                )}
              </PanelBody>
              <PanelFooter className="text-hint text-muted-foreground">
                {(query.trim() || shelf) && (
                  <>
                    <span className="numeric">
                      {visibleNetworks.length} of {networks.length} shown
                    </span>
                    <span className="text-faint">·</span>
                  </>
                )}
                <span>in use first, then unused, then Docker&apos;s own</span>
                {traffic.now > 0 && (
                  <>
                    <span className="text-faint">·</span>
                    <span>traffic is each bridge&apos;s, every two seconds</span>
                  </>
                )}
              </PanelFooter>
            </Panel>

            <Panel
              // Framed: a table: the frame is the edge of its scroll (§2).
              framed
              ref={containersPanel}
              className="scroll-mt-4"
            >
              <PanelHeader title="Containers" count={containers.length}>
                <ChipStrip aria-label="Which containers" bleed={false} className={CHIPS_WRAP}>
                  {LENSES.map(({ value, label, title, tone }) => {
                    const count = lensCounts[value]
                    if (count === 0 && lens !== value) return null
                    return (
                      <FilterChip
                        key={value}
                        selected={lens === value}
                        title={title}
                        onClick={() => setLens(lens === value ? "" : value)}
                      >
                        {tone && <StatusDot tone="warning" />}
                        {label}
                        <ChipCount className={cn(tone && "text-warning opacity-100")}>
                          {count}
                        </ChipCount>
                      </FilterChip>
                    )
                  })}
                </ChipStrip>
                {focused && (
                  <FilterChip
                    selected
                    aria-label={`Show containers on every network, not only ${focused.name}`}
                    onClick={() => setOnNetwork("")}
                  >
                    on {focused.name}
                    <Cross aria-hidden className="size-3" />
                  </FilterChip>
                )}
              </PanelHeader>
              <PanelBody flush>
                {containers.length === 0 ? (
                  <EmptyState
                    icon={Box}
                    title={listed ? "No containers" : "Reading the containers…"}
                    description={
                      listed
                        ? "Nothing on this host is on any network yet."
                        : "They arrive over the same socket as the Containers page."
                    }
                    className="my-4"
                  />
                ) : visibleContainers.length === 0 ? (
                  <EmptyState
                    icon={Box}
                    title="No containers match"
                    description="Clear the network, the chip or the search."
                    className="my-4"
                  />
                ) : (
                  <ContainerNetworkRows
                    key={`${onNetwork}\u0000${lens}\u0000${query}`}
                    rows={visibleContainers}
                    focused={onNetwork || undefined}
                    placements={placements}
                    traffic={containerTraffic}
                    onNetwork={showOn}
                    onOpen={(container) =>
                      router.push(`/docker/containers/${encodeURIComponent(container.id)}`)
                    }
                  />
                )}
              </PanelBody>
              <PanelFooter className="text-hint text-muted-foreground">
                {visibleContainers.length < containers.length && (
                  <>
                    <span className="numeric">
                      {visibleContainers.length} of {containers.length} shown
                    </span>
                    <span className="text-faint">·</span>
                  </>
                )}
                <span>a network&apos;s name narrows the table to it</span>
              </PanelFooter>
            </Panel>

            <AttachDialog
              open={attachTo !== null}
              networkId={attachTo?.id ?? null}
              networkName={attachTo?.name}
              onOpenChange={(open) => !open && setAttachTo(null)}
              onAttached={list.refresh}
              attached={new Set((attachTo?.endpoints ?? []).map((e) => e.container))}
            />
            <RemoveNetworkDialog
              network={removing}
              onOpenChange={(open) => !open && setRemoving(null)}
              onRemoved={list.refresh}
            />
            <PruneDialog open={pruning} onOpenChange={setPruning} onPruned={list.refresh} />
            <NewNetworkDialog
              open={creating || initialReservationId !== ""}
              onOpenChange={onCreatingChange}
              onCreated={list.refresh}
              networks={networks}
              inventoryError={list.error}
              refreshInventory={list.refresh}
              initialReservationId={initialReservationId}
            />
          </>
        )}
      </Page>
    </Workspace>
  )
}

function NetworkToolbar({
  total,
  query,
  onQuery,
  counts,
  shelf,
  onShelf,
}: {
  query: string
  onQuery: (next: string) => void
  counts: Record<string, number>
  total?: number
  shelf: Shelf
  onShelf: (next: Shelf) => void
}) {
  return (
    <PanelToolbar>
      <ListToolbar
        search={
          <SearchInput
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            aria-label="Find networks and containers"
            placeholder="Network, subnet, container, IP"
            containerClassName="sm:w-72"
          />
        }
        actions={
          shelf && (
            <FilterChip
              selected
              className="max-sm:hidden"
              aria-label="Show every network"
              onClick={() => onShelf("")}
            >
              {shelfLabel(shelf)}
              <Cross aria-hidden className="size-3" />
            </FilterChip>
          )
        }
        chips={
          <ChipStrip aria-label="Made by" bleed={false} className={CHIPS_WRAP}>
            <FilterChoices<Shelf>
              all={{ value: "", label: "All networks", count: total }}
              options={[
                ...OWNER_KINDS.map(({ kind, label, title }) => ({ value: kind, label, title })),
                {
                  value: "unused" as const,
                  label: "Unused",
                  title: "Nothing attached: each holds a block of the address pool",
                  mark: <StatusDot tone="warning" />,
                  warning: true,
                },
              ]
                .filter(({ value }) => total === undefined || counts[value] > 0 || shelf === value)
                .map((filter) => ({
                  ...filter,
                  count: total === undefined ? undefined : (counts[filter.value] ?? 0),
                }))}
              value={shelf}
              onChange={onShelf}
            />
          </ChipStrip>
        }
      />
    </PanelToolbar>
  )
}

/**
 * A run of chips that wraps on a phone. `ChipStrip` scrolls sideways there,
 * which on this page cut the last owner off at the edge of a panel that has
 * the height to spare: five chips are two short lines, 16px apart so the
 * 44px press boxes a finger gets meet rather than overlap. The strip's own
 * room above and below is left to it: that is where those boxes are. It
 * stays in its box (`bleed={false}`), so no press box reaches past it.
 */
const CHIPS_WRAP = "mr-auto max-sm:flex-wrap max-sm:gap-y-4 max-sm:overflow-visible"

/**
 * The line's verdict: the pool spent or nearly, which is what fails the next
 * network; else that who is on the networks could not be read, since then
 * none can be called unused or in use; else the networks nothing is attached
 * to, a press of which narrows the table to them; else that every network is
 * in use.
 */
function Verdict({
  plan,
  unused,
  unread,
  pressed,
  onUnused,
}: {
  plan?: ReturnType<typeof addressPlan>
  unused: number
  unread: number
  pressed: boolean
  onUnused: () => void
}) {
  if (plan?.pressure === "full") {
    return <Status tone="danger" label="Address pool full" />
  }
  if (plan?.pressure === "warning") {
    return <Status tone="warning" label={`Address pool ${plan.used} of ${plan.total} taken`} />
  }
  if (unread > 0) {
    return <Status tone="warning" label="Who is on them is unread" />
  }
  if (unused > 0) {
    return (
      <VerdictButton pressed={pressed} onPress={onUnused}>
        <Status tone="warning" label={`${plural(unused, "network")} unused`} />
      </VerdictButton>
    )
  }
  return <Status tone="running" label="Every network in use" />
}

/**
 * Where the pool's blocks come from, and the subnets held outside it, for the
 * address fact's title, with the block the next network would be given.
 */
function poolWords(plan: NonNullable<ReturnType<typeof addressPlan>>) {
  const pools = plan.builtin
    ? "Docker's built-in pools: 172.17–172.31 /16s · 192.168 /20s"
    : `default-address-pools: ${plan.pools.map((p) => `${p.base} in /${p.size}s`).join(" · ")}`
  const outside = plan.outside.map((o) => `${o.network} ${o.cidr}`).join(", ")
  const free = plan.firstFree ? `. The next network gets ${plan.firstFree}` : ""
  return `${pools}${outside ? `. Outside the pools: ${outside}` : ""}${free}`
}
