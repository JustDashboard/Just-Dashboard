"use client"

import { InOut } from "@/components/in-out"
import Link from "@/components/link"
import { useRouter } from "next/navigation"
import { useChoicePress } from "@/components/choice-row"
import { Linked, Trash } from "@/components/icons"
import { useArrivals } from "@/hooks/use-arrivals"
import { useAuth } from "@/hooks/use-auth"
import { ProductLogos, containerProduct, productsByFrequency } from "@/components/product-logo"
import { BLED_LINES } from "@/components/docker/owned-row"
import { ROW_BLEED } from "@/components/row-list"
import { Tag } from "@/components/tag"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbActions, VerbMenu, type Verb } from "@/components/verbs"
import {
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Cidr } from "@/components/address"

import { membersKnown } from "@/lib/docker-networks"
import { plural } from "@/lib/format"
import type { Container, DockerNetwork } from "@/lib/types"
import { cn } from "@/lib/utils"
import {
  attachRefusal,
  isUnused,
  networkHref,
  networkOwner,
  networkStanding,
  removeRefusal,
} from "@/components/docker/networks"

/** A network's bridge as it is read every two seconds. */
export type NetworkRate = {
  rx: number
  tx: number
}

/** The products a network's containers run, most first, for the line after its name. */
function memberProducts(network: DockerNetwork, containers: Map<string, Container>) {
  const ids = (network.endpoints ?? [])
    .map((e) => containers.get(e.container))
    .filter((c): c is Container => c !== undefined)
    .map(containerProduct)
  return productsByFrequency(ids)
}

type RowsProps = {
  rates: Map<string, NetworkRate>
  containers: Map<string, Container>
  onAttach: (network: DockerNetwork) => void
  onRemove: (network: DockerNetwork) => void
}

// The menu owns one column. On a phone the readings take the full line below
// it. With room for all three, compare the readings down the middle instead.
// At enlarged text sizes the entire list can be narrower than the two
// readings side by side. Keep room for both rates, even before a bridge
// reports, and let long names and addresses add lines.
const NARROW_ROW = cn(
  "grid h-26 min-w-0 grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-3 gap-y-1 @lg/network-list:h-16 @lg/network-list:grid-cols-[minmax(0,1fr)_17rem_auto] pointer-coarse:h-28 @lg/network-list:pointer-coarse:h-18",
  "@max-3xs/network-list:h-auto! @max-3xs/network-list:min-h-44 @max-3xs/network-list:gap-x-2 @max-3xs/network-list:py-1.5 @max-3xs/network-list:wrap-anywhere",
)
const NARROW_MENU =
  "col-start-2 row-start-1 grid size-11 place-items-center @lg/network-list:col-start-3 @max-3xs/network-list:w-8 @max-3xs/network-list:self-start @max-3xs/network-list:[&>button]:size-8"
const FACTS = cn(
  "col-span-full row-start-2 grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] items-center gap-3 @lg/network-list:col-span-1 @lg/network-list:col-start-2 @lg/network-list:row-start-1",
  "@max-3xs/network-list:row-auto @max-3xs/network-list:grid-cols-1 @max-3xs/network-list:grid-rows-[auto_2rem] @max-3xs/network-list:justify-items-start @max-3xs/network-list:gap-1",
)
const WAITING = ["w-40", "w-24", "w-36", "w-28", "w-32", "w-36", "w-24", "w-32"]

/**
 * The networks, wide and narrow.
 *
 * A wide table with fixed columns, the network taking what is
 * left: where it is in the address space, who is on it drawn as the products
 * they run, and what its bridge is carrying now.
 * The name is the link to the network's own page; the row is the pointer's
 * larger target for it.
 *
 * It was a column of cards since 2026-09-23, every one the same grey with the
 * same three facts in one line. Eleven networks are compared down their
 * columns — which is busy, which has nothing on it, which holds 172.20 — far
 * more than one is entered, as the containers table argued when it went back
 * to a table (§16). Compact rows keep the same facts.
 *
 * A row holds its height as traffic changes: a network nothing is on and
 * one carrying megabytes take the same lines, so the row under the pointer
 * does not move when a bridge starts or stops carrying.
 */
export function NetworkRows(
  props: { wide: boolean } & (
    { loading: true } | (RowsProps & { rows: DockerNetwork[]; loading?: false })
  ),
) {
  const arrived = useArrivals(props.loading ? [] : props.rows.map((n) => n.id))
  if (!props.wide) {
    return (
      <ul
        aria-label="Networks"
        data-network-list=""
        data-network-ghosts={props.loading || undefined}
        className={cn("@container/network-list", BLED_LINES)}
      >
        {props.loading
          ? WAITING.map((width, index) => (
              <li key={index} aria-hidden className={cn(NARROW_ROW, ROW_BLEED)}>
                <WaitingPair width={width} />
                <div className={NARROW_MENU} />
                <div className={FACTS}>
                  <WaitingPair width="w-28" />
                  <Skeleton className="h-6 w-16 justify-self-end" />
                </div>
              </li>
            ))
          : props.rows.map((network) => (
              <NetworkNarrowRow
                key={network.id}
                network={network}
                arrived={arrived.has(network.id)}
                {...props}
              />
            ))}
      </ul>
    )
  }
  return (
    <Table className="table-fixed" containerClassName="max-h-rail">
      <TableHeader className={stickyTableHeader}>
        <TableRow>
          <TableHead>Network</TableHead>
          <TableHead className="w-48">Subnet</TableHead>
          <TableHead className="w-56">Containers</TableHead>
          <TableHead className="w-36 text-right">Traffic</TableHead>
          <TableHead className="w-24 pointer-coarse:w-28">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody data-network-list="" data-network-ghosts={props.loading || undefined}>
        {props.loading
          ? WAITING.map((width, index) => (
              <TableRow key={index} aria-hidden>
                <TableCell className={CELL}>
                  <WaitingPair width={width} />
                </TableCell>
                <TableCell className={CELL}>
                  <WaitingPair width="w-28" />
                </TableCell>
                <TableCell className={CELL}>
                  <Skeleton className="h-3 w-24" />
                </TableCell>
                <TableCell className={CELL}>
                  <Skeleton className="ml-auto h-6 w-16" />
                </TableCell>
                <TableCell className={CELL} />
              </TableRow>
            ))
          : props.rows.map((network) => (
              <NetworkTableRow
                key={network.id}
                network={network}
                arrived={arrived.has(network.id)}
                {...props}
              />
            ))}
      </TableBody>
    </Table>
  )
}

function WaitingPair({ width }: { width: string }) {
  return (
    <div className="grid h-9 min-w-0 content-center gap-2">
      <Skeleton className={cn("h-3 max-w-full", width)} />
      <Skeleton className="h-2.5 w-20 max-w-full" />
    </div>
  )
}

// The name needs a separate 44px touch target above the owner line.
const CELL = "h-16 py-0 pointer-coarse:h-18"

function NetworkTableRow({
  network,
  arrived,
  rates,
  containers,
  onAttach,
  onRemove,
}: RowsProps & { network: DockerNetwork; arrived: boolean }) {
  const router = useRouter()
  const verbs = useNetworkVerbs({ network, onAttach, onRemove })
  return (
    <TableRow
      data-workspace-item={network.id}
      data-workspace-name={network.name}
      className={cn(
        "group",
        arrived && "animate-rise",
        isUnused(network) && "text-muted-foreground",
      )}
      onActivate={() => router.push(networkHref(network.name))}
    >
      <TableCell className={CELL}>
        <NetworkTitle network={network} />
      </TableCell>
      <TableCell className={CELL}>
        <SubnetReading network={network} />
      </TableCell>
      <TableCell className={CELL}>
        <MembersReading network={network} containers={containers} />
      </TableCell>
      <TableCell className={CELL}>
        <TrafficReading network={network} rate={rates.get(network.id)} />
      </TableCell>
      <TableCell className={cn(CELL, "px-3")}>
        <VerbActions mode="dim" verbs={verbs} className="justify-end" />
      </TableCell>
    </TableRow>
  )
}

/** Keep the link, the actions and the live figures in separate places. */
function NetworkNarrowRow({
  network,
  arrived,
  rates,
  containers,
  onAttach,
  onRemove,
}: RowsProps & { network: DockerNetwork; arrived: boolean }) {
  const { onClick } = useChoicePress({ href: networkHref(network.name) })
  const verbs = useNetworkVerbs({ network, onAttach, onRemove, menu: true })
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the pointer's larger target: the name is the keyboard's link
    <li
      data-workspace-item={network.id}
      data-workspace-name={network.name}
      className={cn(
        NARROW_ROW,
        "group cursor-pointer transition-colors hover:bg-row-hover has-aria-expanded:bg-row-hover",
        ROW_BLEED,
        arrived && "animate-rise",
        isUnused(network) && "text-muted-foreground",
      )}
      onClick={onClick}
    >
      <NetworkTitle network={network} />
      {verbs.length > 0 && (
        <div className={NARROW_MENU}>
          <VerbMenu
            label={`More actions for ${network.name}`}
            verbs={verbs}
            contentClassName="w-64 [&_[data-disabled]]:text-muted-foreground [&_[data-disabled]]:opacity-100"
          />
        </div>
      )}
      <div data-slot="network-facts" className={FACTS}>
        <div className="grid h-9 min-w-0 grid-rows-[1.25rem_1rem] items-center @max-3xs/network-list:h-auto @max-3xs/network-list:grid-rows-none">
          <SubnetReading network={network} inline />
          <MembersReading network={network} containers={containers} inline />
        </div>
        <TrafficReading network={network} rate={rates.get(network.id)} />
      </div>
    </li>
  )
}

/**
 * The name, what it is that the subnet does not say — cut off from the
 * internet, IPv6 — and who made it: a compose project, this dashboard, Docker
 * itself, or nobody in particular.
 */
function NetworkTitle({ network }: { network: DockerNetwork }) {
  const owner = networkOwner(network)
  const driver =
    network.driver === "bridge"
      ? undefined
      : network.driver === "null"
        ? "no network"
        : network.driver
  return (
    <div className="min-w-0 @max-3xs/network-list:contents pointer-coarse:-mt-2">
      <div className="flex min-w-0 items-center gap-2 @max-3xs/network-list:contents pointer-coarse:items-baseline">
        <Link
          data-workspace-primary
          href={networkHref(network.name)}
          title={network.name}
          // The row's own press already opens it for the pointer; this is the
          // link, and must not open it twice.
          onClick={(event) => event.stopPropagation()}
          className={cn(
            "max-w-full min-w-6 truncate rounded-sm text-body leading-6 font-medium focus-ring hover:underline pointer-coarse:min-w-11 pointer-coarse:pt-4 pointer-coarse:leading-7",
            "@max-3xs/network-list:flex @max-3xs/network-list:min-h-11 @max-3xs/network-list:items-center @max-3xs/network-list:pt-0! @max-3xs/network-list:leading-5! @max-3xs/network-list:whitespace-normal",
          )}
        >
          {network.name}
        </Link>
        {(network.internal || network.ipv6) && (
          <span className="contents @max-3xs/network-list:col-span-full @max-3xs/network-list:flex @max-3xs/network-list:flex-wrap @max-3xs/network-list:gap-2">
            {network.internal && (
              <Tag title="Containers on it reach each other and nothing beyond">no internet</Tag>
            )}
            {network.ipv6 && <Tag>IPv6</Tag>}
          </span>
        )}
      </div>
      <p className="truncate text-hint text-muted-foreground @max-3xs/network-list:col-span-full @max-3xs/network-list:whitespace-normal">
        {owner.label}
        {driver && ` · ${driver}`}
        {network.name === "bridge" && " · the default bridge"}
      </p>
    </div>
  )
}

/** The first subnet and the count of any others, with the gateway below on a desk. */
function SubnetReading({ network, inline }: { network: DockerNetwork; inline?: boolean }) {
  const [first, ...more] = network.subnets
  if (!first) {
    return (
      <span className="text-hint text-muted-foreground">
        {network.driver === "host" ? "the host's own addresses" : "no subnet"}
      </span>
    )
  }
  const subnet = (
    <span
      className="inline-flex max-w-full min-w-0 items-center gap-1.5 text-body @max-3xs/network-list:items-baseline"
      title={network.subnets.join(", ")}
    >
      <Cidr cidr={first} className="truncate @max-3xs/network-list:whitespace-normal" />
      {more.length > 0 && (
        <span className="numeric text-hint text-muted-foreground @max-3xs/network-list:shrink-0">
          +{more.length}
        </span>
      )}
    </span>
  )
  if (inline) return subnet
  return (
    <div className="min-w-0">
      {subnet}
      <p className="truncate font-id text-hint text-muted-foreground">
        {network.gateway ? `via ${network.gateway}` : (network.bridge ?? " ")}
      </p>
    </div>
  )
}

/** Who is on it, as the products they run, with how many are running. */
function MembersReading({
  network,
  containers,
  inline,
}: {
  network: DockerNetwork
  containers: Map<string, Container>
  inline?: boolean
}) {
  const count = network.usedBy.length
  // The container listing failed: who is on it is unread, which is not none.
  if (!membersKnown(network)) {
    return (
      <span
        className="text-hint text-warning"
        title={network.membersError ?? "Docker listed the network but not its containers"}
      >
        members unread
      </span>
    )
  }
  if (count === 0) {
    return (
      <span className="text-hint text-muted-foreground" title="Holds a subnet out of the pool">
        nothing attached
      </span>
    )
  }
  // The network list and container stream can disagree during a restart.
  // Keep the attachment count until every member has a live state.
  const states = (network.endpoints ?? []).map((e) => containers.get(e.container)?.state)
  const running =
    states.length === count && states.every((state) => state && state !== "unknown")
      ? states.filter((state) => state === "running").length
      : undefined
  if (inline) {
    const standing = networkStanding(network, running)
    const warning = standing.tone === "warning"
    return (
      <span
        className={cn("numeric text-hint", warning && "text-warning")}
        title={network.usedBy.join(", ")}
      >
        {warning ? standing.label : plural(count, "container")}
      </span>
    )
  }
  const products = memberProducts(network, containers)
  // Counts start under the heading, just like the empty and unread states.
  // Reserve room for three marks so a single mark starts at the same edge.
  return (
    <span className="flex min-w-0 items-center gap-2.5" title={network.usedBy.join(", ")}>
      <span className="min-w-0 flex-1">
        <span className="numeric block truncate text-body">{plural(count, "container")}</span>
        {running !== undefined && (
          <span
            className={cn(
              "numeric block truncate text-hint",
              running < count ? "text-warning" : "text-muted-foreground",
            )}
          >
            {running === count ? "all running" : `${running} running`}
          </span>
        )}
      </span>
      {products.length > 0 && (
        <span data-slot="network-products" className="flex min-w-18 shrink-0">
          <ProductLogos ids={products} room={3} />
        </span>
      )}
    </span>
  )
}

/**
 * The bridge's in and out now. A network with no
 * bridge on this host — host, none, a macvlan riding a card — has no counter
 * of its own to read, and one with nothing attached carries nothing; both say
 * so with a dash rather than drawing a zero.
 */
function TrafficReading({ network, rate }: { network: DockerNetwork; rate?: NetworkRate }) {
  if (!network.bridge || (membersKnown(network) && network.usedBy.length === 0) || !rate) {
    return (
      <p
        className="text-right text-hint text-muted-foreground"
        title={
          !network.bridge
            ? "No bridge on this host carries it"
            : membersKnown(network) && network.usedBy.length === 0
              ? "Nothing attached to carry"
              : "Waiting for traffic readings"
        }
      >
        —
      </p>
    )
  }
  return (
    <InOut
      unit="rate"
      layout="stacked"
      rx={rate.rx}
      tx={rate.tx}
      className="justify-end whitespace-nowrap [&>.numeric]:text-hint [&>.numeric]:leading-4 @max-3xs/network-list:[&>.numeric]:text-left"
    />
  )
}

/**
 * A network's verbs: attach a container where it accepts one, and remove it
 * where Docker would. Both are drawn whether or not they would work, disabled
 * with the reason where they would not — a control that disappears says
 * nothing about why. Removing opens what removing it disturbs, read first.
 */
function useNetworkVerbs({
  network,
  onAttach,
  onRemove,
  menu = false,
}: {
  menu?: boolean
  network: DockerNetwork
  onAttach: (network: DockerNetwork) => void
  onRemove: (network: DockerNetwork) => void
}): Verb[] {
  const { can } = useAuth()
  const verbs: Verb[] = []
  const refusal = attachRefusal(network)
  if (can("service.control") && !refusal?.hidden) {
    verbs.push({
      key: "attach",
      label: menu
        ? "Attach a container"
        : (refusal?.reason ?? `Attach a container to ${network.name}`),
      hint: menu ? refusal?.reason : undefined,
      icon: Linked,
      inline: true,
      disabled: refusal !== undefined,
      run: () => onAttach(network),
    })
  }
  if (can("destructive")) {
    const blocked = removeRefusal(network)
    verbs.push({
      key: "remove",
      label: menu ? "Remove" : (blocked ?? `Remove ${network.name}`),
      hint: menu ? blocked : undefined,
      icon: Trash,
      inline: true,
      danger: !blocked,
      disabled: blocked !== undefined,
      run: () => onRemove(network),
    })
  }
  return verbs
}
