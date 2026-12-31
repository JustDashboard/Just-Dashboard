"use client"

import { Fragment } from "react"
import Link from "@/components/link"
import { Servers } from "@/components/icons"
import { networkOf } from "@/lib/clients"
import { relativeTime } from "@/lib/format"
import type { HistoricalPeer } from "@/lib/network/traffic"
import type { Peer, PortRange } from "@/lib/types"
import { cn } from "@/lib/utils"
import { NETWORK_GLYPH } from "@/components/client-mark"
import { InOut } from "@/components/in-out"
import { ChoiceRow } from "@/components/choice-row"
import {
  ProductGlyph,
  ProductLogo,
  hasProductLogo,
  processProduct,
} from "@/components/product-logo"
import { chosenPort, portsHref } from "@/components/proxy/ports-list"
import { VerbActions, type Verb } from "@/components/verbs"
import { addressHref, reached, shortAddress } from "@/components/network/connections/model"

/** An address drawn as the network it is on: Tailscale's mark for the tailnet, a glyph for the rest. */
export function AddressMark({
  address,
  owner,
  className,
}: {
  address: string
  owner?: string
  className?: string
}) {
  const network = networkOf(address)
  const product = owner && processProduct(owner)
  const tile = (
    <ProductLogo
      id={network.product}
      fallback={NETWORK_GLYPH[network.kind]}
      size="sm"
      className={className}
    />
  )
  // When the program column gives way, its mark still fits beside the
  // address without taking any of the line that names the network and owner.
  if (!product || product === network.product) return tile
  return (
    <span className="relative flex shrink-0">
      {tile}
      <span className="absolute -right-1 -bottom-1 flex size-4.5 items-center justify-center rounded-check bg-control ring-2 ring-(--panel-ground) @3xl/choice:hidden">
        <ProductGlyph id={product} className="size-3" />
      </span>
    </span>
  )
}

/** A program as the product it is, at the line's height, or a server glyph where it is none. */
export function ProgramGlyph({ name }: { name: string }) {
  const product = processProduct(name)
  return product && hasProductLogo(product) ? (
    <ProductGlyph id={product} />
  ) : (
    <Servers aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  )
}

/** A local port picked by the kernel for an outgoing call has no listener. */
export function portDestination(port: number, range?: PortRange | null) {
  if (chosenPort(port, range)) {
    return { href: portsHref({ q: `:${port}` }), label: `What listens on port ${port}` }
  }
}

export function PortLinks({
  ports,
  range,
  colon,
}: {
  ports: number[]
  range?: PortRange | null
  /** Each port written as an address ends: ":443". */
  colon?: boolean
}) {
  if (ports.length === 0) return <>—</>
  return (
    <>
      {ports.map((port, i) => {
        const destination = portDestination(port, range)
        const text = colon ? `:${port}` : port
        return (
          <Fragment key={port}>
            {i > 0 && ", "}
            {destination ? (
              <Link
                href={destination.href}
                aria-label={destination.label}
                className="rounded-sm underline-offset-4 focus-ring hover:text-foreground hover:underline"
              >
                {text}
              </Link>
            ) : (
              text
            )}
          </Fragment>
        )
      })}
    </>
  )
}

/**
 * An address as a card's name: whole in a wide row, and on a phone, where an
 * IPv6 address is wider than the line, both of its ends (`shortAddress`) —
 * the card's link and the address's own page say it whole.
 */
export function AddressName({ address }: { address: string }) {
  const short = shortAddress(address, 17)
  if (short === address) return <span className="font-id">{address}</span>
  return (
    <span className="font-id" title={address}>
      <span className="@2xl/choice:hidden">{short}</span>
      <span className="@max-2xl/choice:hidden">{address}</span>
    </span>
  )
}

/** A figure and its word, right-aligned in a column of its own width. */
function Figure({
  value,
  word,
  className,
}: {
  value: React.ReactNode
  word: string
  className?: string
}) {
  return (
    <span className={cn("numeric shrink-0 text-right text-hint whitespace-nowrap", className)}>
      <span className="text-body font-medium text-foreground">{value}</span>{" "}
      <span className="text-muted-foreground">{word}</span>
    </span>
  )
}

/**
 * One remote address on the live list, at one height whatever it carries:
 * the network it is on, the address over that network's name, where it
 * connects drawn as the product it reached with the ports it reached it on,
 * and its sockets and the established ones as figures in columns of their
 * own. It opens the address's page; its verbs are in the menu. What folding
 * kept besides — transports, far-end ports, states, the other programs — is
 * on that page rather than a third and fourth line here.
 */
export function PeerRow({
  peer,
  blocked,
  range,
  verbs,
}: {
  peer: Peer
  blocked: boolean
  range?: PortRange | null
  verbs: Verb[]
}) {
  const network = networkOf(peer.address)
  const program = reached(peer)
  const others = peer.processes.length - 1
  return (
    <ChoiceRow
      workspaceItem={{ id: peer.address, name: peer.address }}
      leading={<AddressMark address={peer.address} owner={peer.processes[0]} />}
      title={<AddressName address={peer.address} />}
      verb={`Open ${peer.address}`}
      href={addressHref(peer.address)}
      description={
        <>
          {network.label}
          {blocked && <span className="text-destructive"> · blocked</span>}
          {/* Narrower than the destination's column, the line names what it reached. */}
          <span className="@3xl/choice:hidden"> · {program}</span>
        </>
      }
      trailing={
        <span className="flex items-center gap-5">
          <span
            className="hidden w-60 min-w-0 items-center gap-2 text-body @3xl/choice:flex @5xl/choice:w-72"
            data-slot="peer-destination"
          >
            <ProgramGlyph name={program} />
            <span className="min-w-0 truncate font-medium">{program}</span>
            {others > 0 && (
              <span
                className="numeric shrink-0 text-hint text-muted-foreground"
                title={peer.processes.slice(1).join(", ")}
              >
                +{others}
              </span>
            )}
            <span className="min-w-0 truncate font-id text-hint text-muted-foreground">
              <PortLinks ports={peer.ports} range={range} />
              {peer.service && ` · ${peer.service}`}
            </span>
          </span>
          <Figure
            value={peer.count}
            word={peer.count === 1 ? "socket" : "sockets"}
            className="w-20"
          />
          <Figure value={peer.established} word="active" className="w-16 @max-2xl/choice:hidden" />
        </span>
      }
      actions={<VerbActions dim verbs={verbs} menuLabel={`Actions for ${peer.address}`} />}
    />
  )
}

/**
 * One remote address as socket history kept it in an hour, in the live row's
 * shape: who held its sockets, how many, and what TCP carried. It opens the
 * address's page on the same hour.
 */
export function RecordedRow({ peer, hour }: { peer: HistoricalPeer; hour: string }) {
  const network = networkOf(peer.address)
  const owners = peer.owners.join(", ")
  return (
    <ChoiceRow
      workspaceItem={{ id: peer.address, name: peer.address }}
      leading={<AddressMark address={peer.address} owner={peer.owners[0]} />}
      title={<AddressName address={peer.address} />}
      verb={`Open ${peer.address}`}
      href={addressHref(peer.address, { tab: "past", hour })}
      description={
        <>
          {network.label}
          <span className="@3xl/choice:hidden"> · {owners}</span>
          <span className="@max-3xl/choice:hidden">
            {" "}
            · seen {relativeTime(peer.firstSeen)} to {relativeTime(peer.lastSeen)}
          </span>
        </>
      }
      trailing={
        <span className="flex items-center gap-5">
          <span className="hidden w-60 min-w-0 items-center gap-2 text-body @3xl/choice:flex @5xl/choice:w-72">
            <ProgramGlyph name={peer.owners[0] ?? ""} />
            <span className="min-w-0 truncate font-medium">{owners}</span>
            <span className="min-w-0 truncate font-id text-hint text-muted-foreground">
              {peer.protocols.join("/").toUpperCase()} {peer.localPorts.join(", ")}
            </span>
          </span>
          <Figure
            value={peer.sockets}
            word={peer.sockets === 1 ? "socket" : "sockets"}
            className="w-20"
          />
          <InOut
            rx={peer.rxBytes}
            tx={peer.txBytes}
            unit="flow"
            className="w-36 shrink-0 text-right @max-2xl/choice:hidden"
          />
        </span>
      }
    />
  )
}
