"use client"

import { useMemo } from "react"
import { Globe, Layers, LockClosed, RotateClockwise, Router, Servers } from "@/components/icons"
import type { NetworkLink } from "@/lib/types"
import { WireMark } from "@/components/wire/wire"
import { ProductGlyph, hasProductLogo, imageProduct } from "@/components/product-logo"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ReadingLine, ReadingLines } from "@/components/reading-line"
import { LinkGlyph, linkProduct } from "@/components/network/marks"
import { deviceHref, deviceEnds, type DeviceTab, type EndNode } from "./device-facts"
import { nameSays } from "@/lib/label-words"

/** A side says this many ends and folds the rest into one line. */
const DRAWN = 5

/**
 * What a device is wired to, as two short lists: what it leads to (the
 * internet behind an uplink, a tunnel's other end, the namespace a veth leads
 * into, the card a VLAN rides on, a bridge's ports) and what this server does
 * with it (the bridge it is a port of, what rides on it, where the server
 * answers). Every end that is a thing with a page opens it; a namespace opens
 * on its own page, and the address opens the device's own Addresses.
 *
 * A wiring picture with the device in the middle stood here until 0.9.22
 * (#721); the chart above shows the device's traffic.
 */
export function DeviceEnds({
  link,
  links,
  onOpenNamespace,
  onTab,
}: {
  link: NetworkLink
  links: NetworkLink[]
  onOpenNamespace: (kind: "named" | "container", name: string) => void
  onTab: (tab: DeviceTab) => void
}) {
  const ends = useMemo(() => deviceEnds(link, links), [link, links])
  const byName = useMemo(() => new Map(links.map((l) => [l.name, l])), [links])

  const line = (described: EndNode) => {
    const other = described.device ? byName.get(described.device) : undefined
    const inside = described.namespace
    const href = described.device ? deviceHref(described.device) : described.href
    // The line's press lies over its eyebrow ("VLAN 30", "Answers at"), the
    // first words it shows, so a label that does not say it is led by it
    // (WCAG 2.5.3): a voice user says what they see.
    const said = (label: string) =>
      nameSays(label, described.eyebrow) ? label : `${described.eyebrow}: ${label}`
    const press = inside
      ? {
          onPress: () => onOpenNamespace(inside.kind, inside.name),
          label: said(
            inside.kind === "named"
              ? `Open namespace ${inside.name}`
              : `Open ${inside.name}’s namespace`,
          ),
        }
      : !href && described.tab
        ? {
            onPress: () => onTab(described.tab!),
            label: said(`${link.name}’s addresses · ${described.title}`),
          }
        : href
          ? { href, label: described.device ? said(`Open ${described.device}`) : undefined }
          : {}
    return (
      <ReadingLine
        key={described.id}
        {...press}
        mark={<EndMark node={described} device={other} links={links} />}
        name={described.eyebrow}
        hint={described.hint}
      >
        {described.mono ? <span className="font-mono">{described.title}</span> : described.title}
      </ReadingLine>
    )
  }

  const side = (
    title: string,
    nodes: EndNode[],
    empty: string,
    more?: { words: string; onPress: () => void },
  ) => (
    <Panel plain aria-label={title}>
      <PanelHeader title={title} count={nodes.length > 0 ? nodes.length : undefined} />
      <PanelBody>
        {nodes.length === 0 ? (
          <p className="text-hint text-muted-foreground">{empty}</p>
        ) : (
          // The sides already split the page. Splitting each side again
          // left no space for an address next to a reading's trend slot.
          <ReadingLines className="xl:grid-cols-1">
            {nodes.slice(0, DRAWN).map(line)}
            {nodes.length > DRAWN && more && (
              <ReadingLine
                onPress={more.onPress}
                label={more.words}
                mark={
                  <WireMark tone="neutral" size="md">
                    <span className="numeric text-hint">+{nodes.length - DRAWN}</span>
                  </WireMark>
                }
                name="More"
              >
                {more.words}
              </ReadingLine>
            )}
          </ReadingLines>
        )}
      </PanelBody>
    </Panel>
  )

  return (
    <div className="grid min-w-0 gap-8 xl:grid-cols-2">
      {side(
        "Leads to",
        ends.away,
        link.kind === "dummy" ? "No wire: it only holds addresses." : "Nothing on its far side.",
        {
          words: `${ends.away.length - DRAWN} more ports`,
          onPress: () => onTab("ports"),
        },
      )}
      {side("On this server", ends.here, "No address, and nothing rides on it.")}
    </div>
  )
}

function DeviceGlyph({ link }: { link: Pick<NetworkLink, "kind" | "owner" | "containerImage"> }) {
  const product = linkProduct(link)
  return product && hasProductLogo(product) ? (
    <ProductGlyph id={product} />
  ) : (
    <LinkGlyph kind={link.kind} />
  )
}

function EndMark({
  node,
  device,
  links,
}: {
  node: EndNode
  device?: NetworkLink
  links: NetworkLink[]
}) {
  const glyph = () => {
    if (device) return <DeviceGlyph link={device} />
    switch (node.kind) {
      case "internet":
        return <Globe aria-hidden />
      case "self":
        return <RotateClockwise aria-hidden />
      case "peers":
        return <ProductGlyph id={node.eyebrow === "Tailscale" ? "tailscale" : "wireguard"} />
      case "remote":
        return <Router aria-hidden />
      case "address":
        return <Servers aria-hidden />
      case "namespace": {
        // A container's namespace is drawn as what the container runs.
        const image = links.find(
          (l) => l.container === node.namespace?.name && l.containerImage,
        )?.containerImage
        const product = image ? imageProduct(image) : undefined
        return product && hasProductLogo(product) ? (
          <ProductGlyph id={product} />
        ) : (
          <Layers aria-hidden />
        )
      }
      case "device":
        return <LinkGlyph kind="veth" />
      default:
        return <LockClosed aria-hidden />
    }
  }
  return (
    <WireMark tone="logo" size="md">
      {glyph()}
    </WireMark>
  )
}
