"use client"

import { ArrowDown, ArrowUp, CheckCircle, Hash, NetworkDevice, Warning } from "@/components/icons"
import { ownerConsequence } from "@/lib/docker-networks"
import { calendarDate } from "@/lib/format"
import type { DockerNetwork, NetworkDetail } from "@/lib/types"
import { Detail, DetailList } from "@/components/detail-list"
import { Panel, PanelHeader } from "@/components/panel"
import { NoReading, ReadingLine, ReadingLines } from "@/components/reading-line"
import { TileTrend } from "@/components/sparkline"
import { LiveBytes } from "@/components/live-figure"
import { WireMark } from "@/components/wire/wire"
import { Cidr } from "@/components/address"
import { RX, TX } from "@/components/network/rate-pair"
import type { NetworkRate } from "@/components/docker/network-band"
import {
  hostCapacity,
  isDashboardOwn,
  networkOwner,
  refusesAttach,
  type MemberReading,
} from "@/components/docker/networks"

/**
 * What a network is carrying and holding, as four lines under its picture: in
 * and out on its bridge with their last two minutes, how much of its subnet
 * its members take, and whether they can call each other by name — which on
 * the default bridge they cannot, the commonest reason "db" does not resolve.
 *
 * They were the sheet's four tiles: a figure over a caption, twice with a
 * meter. Members was one of them; it is the page's identity line now.
 */
export function NetworkReadings({
  network,
  members,
  bridge,
  loading,
}: {
  network?: DockerNetwork
  members: MemberReading[]
  /** The bridge's rate now and its last two minutes; undefined where it has none or none yet. */
  bridge?: NetworkRate
  loading: boolean
}) {
  const waiting = loading || !network
  const v4 = network?.subnets.find((s) => !s.includes(":"))
  const capacity = v4 ? hostCapacity(v4) : 0
  const addressed = members.filter((m) => m.ipv4).length
  const unbridged = network && !network.bridge
  const names = network ? naming(network) : undefined
  const device = network?.bridge
  return (
    // One column until the window is wide: beside the rail two columns leave
    // a sentence a hundred pixels, and it is a sentence that is being read.
    <ReadingLines className="min-[1700px]:grid-cols-2 xl:grid-cols-1">
      <ReadingLine
        mark={
          <WireMark size="md" hue={RX}>
            <ArrowDown aria-hidden />
          </WireMark>
        }
        name="Received"
        hint={
          waiting
            ? undefined
            : unbridged
              ? "no bridge on this server to count"
              : device && <span className="font-mono">{device}</span>
        }
        trend={
          bridge && (
            <TileTrend
              values={bridge.points.map((p) => p.rx)}
              color={RX}
              label="Received over the last two minutes"
            />
          )
        }
      >
        {bridge ? (
          <>
            <LiveBytes value={bridge.rx} suffix="/s" /> in
          </>
        ) : (
          <NoReading>{waiting || !unbridged ? "Reading its bridge…" : "Not counted"}</NoReading>
        )}
      </ReadingLine>
      <ReadingLine
        mark={
          <WireMark size="md" hue={TX}>
            <ArrowUp aria-hidden />
          </WireMark>
        }
        name="Sent"
        hint={
          waiting
            ? undefined
            : unbridged
              ? "host, none and macvlan carry their own"
              : "everything its members sent each other and the world"
        }
        trend={
          bridge && (
            <TileTrend
              values={bridge.points.map((p) => p.tx)}
              color={TX}
              label="Sent over the last two minutes"
            />
          )
        }
      >
        {bridge ? (
          <>
            <LiveBytes value={bridge.tx} suffix="/s" /> out
          </>
        ) : (
          <NoReading>{waiting || !unbridged ? "Reading its bridge…" : "Not counted"}</NoReading>
        )}
      </ReadingLine>
      <ReadingLine
        mark={
          <WireMark size="md" hue="var(--tag-pink)">
            <Hash aria-hidden />
          </WireMark>
        }
        name="Addresses"
        hint={
          waiting ? undefined : v4 ? (
            <>
              <Cidr cidr={v4} />
              {network.gateway && (
                <>
                  {" "}
                  · gateway <span className="font-mono">{network.gateway}</span>
                </>
              )}
            </>
          ) : network.driver === "host" ? (
            "its containers share the server's addresses"
          ) : (
            "Docker gave it none"
          )
        }
      >
        {waiting ? (
          <NoReading>Reading its subnet…</NoReading>
        ) : capacity > 0 ? (
          <span className="numeric">
            {addressed.toLocaleString()} of {capacity.toLocaleString()} taken
          </span>
        ) : (
          <NoReading>No IPv4 subnet</NoReading>
        )}
      </ReadingLine>
      <ReadingLine
        mark={
          names?.tone === "warning" ? (
            <WireMark size="md" tone="warning">
              <Warning aria-hidden />
            </WireMark>
          ) : names?.tone === "ok" ? (
            <WireMark size="md" tone="success">
              <CheckCircle aria-hidden />
            </WireMark>
          ) : (
            <WireMark size="md">
              <NetworkDevice aria-hidden className="text-muted-foreground" />
            </WireMark>
          )
        }
        name="Names"
        hint={names?.hint}
      >
        {names ? names.words : <NoReading>Reading who answers…</NoReading>}
      </ReadingLine>
    </ReadingLines>
  )
}

/** Whether a network's members can call each other by name, and why not where they cannot. */
function naming(network: Pick<DockerNetwork, "name" | "driver">): {
  tone: "ok" | "warning" | "none"
  words: string
  hint: string
} {
  if (network.driver === "host") {
    return {
      tone: "none",
      words: "The server's own names",
      hint: "a container here is the server, on its ports",
    }
  }
  if (network.driver === "null") {
    return { tone: "none", words: "Nothing to name", hint: "a container here has no interface" }
  }
  if (network.name === "bridge") {
    return {
      tone: "warning",
      words: "No names on the default bridge",
      hint: "reached only by address, which changes on a recreate",
    }
  }
  return {
    tone: "ok",
    words: "Members answer by name",
    hint: "its container name, its service and any alias",
  }
}

/** One label column for every section, so the values stand on one edge down the page. */
const LIST = "grid-cols-[9.5rem_minmax(0,1fr)] gap-y-2 pt-3 max-sm:grid-cols-[7.5rem_minmax(0,1fr)]"

/**
 * What Docker was told when the network was made, for the reader who came to
 * check one setting: where its addresses come from, what acts on it next,
 * whether it reaches the internet and takes new members, then its driver's
 * options and its labels as they are written.
 */
export function NetworkConfiguration({
  network,
  detail,
}: {
  network: DockerNetwork
  /** The inspect, which alone has the driver's options. */
  detail?: NetworkDetail
}) {
  const options = Object.entries(detail?.options ?? {})
  const labels = Object.entries(network.labels ?? {})
  const owner = networkOwner(network)
  const consequence = ownerConsequence(network.owner)
  return (
    <div className="flex min-w-0 flex-col gap-8 pb-4">
      <Panel plain>
        <PanelHeader title="Addresses" />
        <DetailList className={LIST}>
          <Detail label="Subnets" className="text-body">
            {network.subnets.length > 0 ? (
              <span className="flex flex-col">
                {network.subnets.map((s) => (
                  <Cidr key={s} cidr={s} />
                ))}
              </span>
            ) : network.driver === "host" ? (
              "the server's own"
            ) : (
              "none"
            )}
          </Detail>
          <Detail label="Gateway" className="font-mono text-body">
            {network.gateway || "—"}
          </Detail>
          <Detail label="IPv6" className="text-body">
            {network.ipv6 ? "on" : "off"}
          </Detail>
        </DetailList>
      </Panel>

      <Panel plain>
        <PanelHeader title="How it behaves" />
        <DetailList className={LIST}>
          <Detail label="Made by" className="text-body leading-relaxed">
            {owner.label}
            {consequence && <span className="block text-muted-foreground">{consequence}</span>}
          </Detail>
          <Detail label="Driver" className="text-body">
            {network.driver === "null" ? "none" : network.driver}
            {network.bridge && (
              <span className="ml-2 font-mono text-muted-foreground">{network.bridge}</span>
            )}
          </Detail>
          <Detail label="Reaches the internet" className="text-body">
            {network.internal ? "no — its members reach only each other" : "yes"}
          </Detail>
          {/*
            `docker network connect` works on any local network, compose's
            included; Docker's attachable flag only lets standalone containers
            onto a swarm overlay, so it is said only for one.
          */}
          <Detail label="Accepts new members" className="text-body">
            {isDashboardOwn(network)
              ? "no — the dashboard's own"
              : refusesAttach(network)
                ? "swarm services only"
                : network.scope === "swarm"
                  ? "yes, standalone containers too"
                  : "yes, while running"}
          </Detail>
          <Detail label="Scope" className="text-body">
            {network.scope || "local"}
          </Detail>
          <Detail label="Created" className="text-body">
            {network.created ? calendarDate(network.created) : "—"}
          </Detail>
          <Detail label="ID" className="font-mono text-xs break-all">
            {network.id}
          </Detail>
        </DetailList>
      </Panel>

      {options.length > 0 && (
        <Panel plain>
          <PanelHeader title="Driver options" />
          <DetailList className={LIST}>
            {options.map(([key, value]) => (
              <Detail
                key={key}
                label={key.replace(/^com\.docker\.network\./, "")}
                className="font-mono text-xs break-all"
              >
                {value}
              </Detail>
            ))}
          </DetailList>
        </Panel>
      )}

      {labels.length > 0 && (
        <Panel plain>
          <PanelHeader title="Labels" />
          <ul className="space-y-1 pt-3 font-mono text-hint leading-relaxed text-muted-foreground">
            {labels.map(([key, value]) => (
              <li key={key} className="truncate" title={`${key}=${value}`}>
                {key}={value}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  )
}
