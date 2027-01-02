"use client"

import { Globe, Shield, Linked } from "@/components/icons"
import { plural } from "@/lib/format"
import type { NetworkLink, NetworkOverview } from "@/lib/types"
import { ProductGlyph, ProductGlyphs, containerProducts } from "@/components/product-logo"
import { WireMark } from "@/components/wire/wire"
import { Bone } from "@/components/bone"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { LinkGlyph } from "@/components/network/marks"
import { firewallProduct } from "@/components/network/firewall-words"
import { linkRates } from "@/components/network/topology-reading"
import { deviceHref } from "@/components/network/interfaces/device-facts"

/** One line of the list: what it is, where it sits, and the device its rates are read from. */
type Node = {
  id: string
  lane: "outside" | "inside"
  mark: React.ReactNode
  /** The kind, over the name: "Uplink · ens3", "WireGuard", "Docker · 3 containers". */
  eyebrow: string
  title: React.ReactNode
  /** One line: an address or a state, then what it carries. */
  hint: React.ReactNode
  tone?: "warning"
  href?: string
}

/**
 * What this server is joined to, said as lines rather than drawn (#721): the
 * firewall in front of it and the connections it holds, then what is outside
 * it — the internet through its uplink, the tailnet, each WireGuard or other
 * tunnel — and the networks it is the gateway of — each Docker network with
 * the products its containers run, each bridge or VLAN made here. Each line
 * says its address or state and what it carries in and out. Paths in use
 * counts the tracked flows once, across all of their endpoints.
 *
 * It was a wiring picture until 0.9.22: the same facts on nodes joined by
 * wires that moved with the bytes. The wires said nothing the rates do not.
 */
export function Topology({
  overview,
  links,
}: {
  overview: NetworkOverview
  /** The devices with their freshest rates; the overview's own until the live ring lands. */
  links: NetworkLink[]
}) {
  const nodes = buildNodes(overview, links)
  return (
    <ReadingLines reflow data-testid="topology">
      <FirewallLine overview={overview} />
      <ConnectionsLine overview={overview} />
      {nodes.map((node) => (
        <ReadingLine
          key={node.id}
          className="[&_.text-hint]:h-auto [&_.text-hint]:whitespace-normal"
          href={node.href}
          mark={node.mark}
          name={
            <span className={node.tone === "warning" ? "text-warning" : undefined}>
              {node.eyebrow}
            </span>
          }
          hint={node.hint}
        >
          {node.title}
        </ReadingLine>
      ))}
    </ReadingLines>
  )
}

/** The firewall in front of the server, in the words the page's firewall uses. */
function FirewallLine({ overview }: { overview: NetworkOverview }) {
  const firewall = overview.firewall
  const unread = overview.observations?.some(
    (source) => source.source === "firewall" && source.state === "failed",
  )
  const off = !unread && (!firewall.available || !firewall.enabled)
  const product = !unread && !off && firewallProduct(firewall.backend)
  return (
    <ReadingLine
      href="/network/firewall"
      mark={
        product ? (
          <WireMark tone="logo" size="md">
            <ProductGlyph id={product} />
          </WireMark>
        ) : (
          <ReadingMark glyph={Shield} tone={off ? "warning" : "default"} hue="var(--chart-1)" />
        )
      }
      name="Firewall"
      hint={
        overview.gateway.dropped > 0 ? (
          <span className="numeric" title={refusedBy(overview)}>
            {overview.gateway.dropped.toLocaleString()} refused since loaded
          </span>
        ) : (
          refusedBy(overview)
        )
      }
    >
      {unread
        ? "Not read"
        : !firewall.available
          ? "No firewall"
          : !firewall.enabled
            ? `${firewall.backend} not enforcing`
            : `${firewall.backend} · ${firewall.incoming ?? "—"} inbound`}
    </ReadingLine>
  )
}

/** The connections the server holds, and how many of them came from the internet. */
function ConnectionsLine({ overview }: { overview: NetworkOverview }) {
  const { connections } = overview
  return (
    <ReadingLine
      href="/network/connections"
      mark={<ReadingMark glyph={Linked} hue="var(--chart-2)" />}
      name="Connections"
      hint={
        <span className="numeric" data-testid="hub-connections">
          {connections.fromInternet.toLocaleString()} from the internet ·{" "}
          {connections.listening.toLocaleString()} listening
        </span>
      }
    >
      <span className="numeric">{plural(connections.total, "connection")}</span>
    </ReadingLine>
  )
}

/** What did the refusing: the lists and limits in force. */
function refusedBy(overview: NetworkOverview) {
  const { blocklists, limits } = overview.gateway
  return blocklists + limits === 0
    ? "no blocklist or rate limit yet"
    : `${plural(blocklists, "blocklist")} and ${plural(limits, "limit")} in force`
}

/**
 * The list before its first read: the firewall, the connections and as many
 * lines a side as the last visit had, each waiting at a line's own height so
 * the blocks under it stand where they will.
 */
export function TopologyLoading({
  outside = 3,
  inside = 3,
}: {
  outside?: number
  inside?: number
}) {
  const rows = 2 + outside + inside
  return (
    <ReadingLines reflow aria-busy>
      {Array.from({ length: rows }, (_, i) => (
        <ReadingLine
          key={i}
          mark={
            <WireMark tone="neutral" size="md">
              <Globe aria-hidden className="opacity-0" />
            </WireMark>
          }
          name={<Bone className="w-20" />}
          hint={<Bone className="w-32" />}
        >
          <NoReading>
            <Bone className="w-28" />
          </NoReading>
        </ReadingLine>
      ))}
    </ReadingLines>
  )
}

/** Even a full IPv6 prefix leaves room for both rates on a phone. */
function hintLine(first: React.ReactNode, devices: NetworkLink[]) {
  const rates = linkRates(devices)
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1">
      <span className="min-w-0 wrap-anywhere">{first}</span>
      {rates && <span className="numeric max-w-full shrink-0 wrap-anywhere">{rates}</span>}
    </span>
  )
}

/** The lines, from the overview's devices and Docker networks. Pure, so it is testable. */
export function buildNodes(overview: NetworkOverview, links: NetworkLink[]): Node[] {
  const byName = new Map(links.map((l) => [l.name, l]))
  const nodes: Node[] = []
  const uplinks = links.filter((l) => l.uplink)
  const unfiltered = !overview.firewall.available || !overview.firewall.enabled
  const v4 = overview.publicAddresses.find((a) => !a.includes(":"))
  const anyPublic = v4 ?? overview.publicAddresses[0]

  nodes.push({
    id: "internet",
    lane: "outside",
    mark: (
      <WireMark tone={unfiltered ? "warning" : "logo"} size="md">
        <Globe aria-hidden />
      </WireMark>
    ),
    eyebrow: uplinks.length > 0 ? `Uplink · ${uplinks.map((l) => l.name).join(", ")}` : "No uplink",
    title: unfiltered ? "The internet · no firewall filters it" : "The internet",
    hint: hintLine(
      <span className="font-mono">
        {anyPublic ? anyPublic.replace(/\/\d+$/, "") : "no public address"}
        {overview.publicAddresses.length > 1 && ` +${overview.publicAddresses.length - 1}`}
      </span>,
      uplinks,
    ),
    tone: unfiltered ? "warning" : undefined,
    href: uplinks[0] ? deviceHref(uplinks[0].name) : "/network/interfaces",
  })

  for (const l of links) {
    if (l.uplink || l.role !== "tunnel" || l.owner === "kernel") continue
    const tailnet = l.owner === "tailscale"
    const down = !l.adminUp
    const address = l.addresses.find((a) => a.family === "inet")?.cidr ?? l.addresses[0]?.cidr
    const id = `link:${l.name}`
    nodes.push({
      id,
      lane: "outside",
      mark: (
        <WireMark tone={down ? "neutral" : "logo"} size="md">
          {tailnet ? (
            <ProductGlyph id="tailscale" />
          ) : l.kind === "wireguard" ? (
            <ProductGlyph id="wireguard" />
          ) : (
            <LinkGlyph kind={l.kind} />
          )}
        </WireMark>
      ),
      eyebrow: tailnet ? "Tailscale" : l.kind === "wireguard" ? "WireGuard" : l.kind.toUpperCase(),
      title: tailnet ? "Tailnet" : l.remote ? `${l.name} → ${l.remote}` : l.name,
      hint: hintLine(
        down ? (
          "down"
        ) : tailnet && overview.vpn.tailscale.installed ? (
          `${overview.vpn.tailscale.online} of ${overview.vpn.tailscale.peers} online`
        ) : l.kind === "wireguard" && overview.vpn.wireguard.installed ? (
          `${overview.vpn.wireguard.online} of ${overview.vpn.wireguard.peers} peers online`
        ) : (
          <span className="font-mono">{address ? address.replace(/\/(32|128)$/, "") : l.name}</span>
        ),
        down ? [] : [l],
      ),
      href: tailnet || l.kind === "wireguard" ? "/network/vpn" : deviceHref(l.name),
    })
  }

  for (const network of overview.dockerNetworks) {
    const bridge = network.bridge ? byName.get(network.bridge) : undefined
    if (network.containers.length === 0 && network.name === "bridge") continue
    // The network already carries Docker. Only named workloads add information.
    const products = containerProducts(network.containers).filter((id) => id !== "docker")
    const id = `docker:${network.id}`
    nodes.push({
      id,
      lane: "inside",
      mark: (
        <WireMark tone="logo" size="md">
          <ProductGlyph id="docker" />
        </WireMark>
      ),
      eyebrow: `Docker · ${plural(network.containers.length, "container")}`,
      title: (
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{network.name}</span>
          <ProductGlyphs ids={products} max={4} />
        </span>
      ),
      hint: hintLine(
        <span className="font-mono">{network.subnets[0] ?? network.bridge}</span>,
        bridge ? [bridge] : [],
      ),
      href: `/docker/networks/${encodeURIComponent(network.name)}`,
    })
  }

  for (const l of links) {
    if (l.owner === "docker" || l.uplink) continue
    const inside =
      l.managed ||
      (l.role === "bridge" && l.owner !== "kernel") ||
      (l.role === "vlan" && l.owner !== "kernel") ||
      (l.role === "physical" && l.addresses.length > 0)
    if (!inside || l.master) continue
    const address = l.addresses.find((a) => a.scope === "global")?.cidr
    const id = `link:${l.name}`
    nodes.push({
      id,
      lane: "inside",
      mark: (
        <WireMark tone={l.adminUp ? "logo" : "neutral"} size="md">
          <LinkGlyph kind={l.kind} />
        </WireMark>
      ),
      eyebrow:
        l.role === "bridge"
          ? `Bridge${l.members?.length ? ` · ${plural(l.members.length, "port")}` : ""}`
          : l.role === "vlan"
            ? `VLAN${l.vlanId ? ` ${l.vlanId}` : ""}`
            : "Network card",
      title: <span className="font-mono">{l.name}</span>,
      hint: hintLine(
        <span className="font-mono">{!l.adminUp ? "down" : (address ?? "no address")}</span>,
        l.adminUp ? [l] : [],
      ),
      href: deviceHref(l.name),
    })
  }
  return nodes
}
