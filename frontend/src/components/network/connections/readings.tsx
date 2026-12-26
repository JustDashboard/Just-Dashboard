"use client"

import { useEffect, useMemo, useState } from "react"
import { Servers } from "@/components/icons"
import { plural } from "@/lib/format"
import type { NetworkKind } from "@/lib/clients"
import type { Connections } from "@/lib/types"
import { useViewState } from "@/lib/view-state"
import { Bone } from "@/components/bone"
import { NETWORK_GLYPH } from "@/components/client-mark"
import { ProductGlyph, hasProductLogo, processProduct } from "@/components/product-logo"
import { portsHref } from "@/components/proxy/ports-list"
import { WireMark } from "@/components/wire/wire"
import { TileTrend } from "@/components/sparkline"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { INLINE_LINK } from "@/components/inline-link"
import Link from "next/link"
import { PLACES, foldPeers, type Place, type Program } from "@/components/network/connections/model"

/** The programs said before the rest fold into "N more". */
const PROGRAMS = 5

/**
 * Where the callers are and what they reached, said as lines (#721; a wiring
 * picture until 0.9.22). Each place — the internet, the tailnet, the local
 * networks — is a line with how many addresses and sockets it holds, its
 * busiest addresses, and its count over every read since the page opened
 * (the backend keeps no history of connections, and a count that is only
 * ever "now" cannot show that the burst was ten minutes ago). The internet's
 * line is the list's "From the internet" chip. Loopback never left the
 * machine and is said in the section's head, with what listens.
 *
 * Under the places, the programs they reached, each as the product it is
 * with the ports it answered on; a press narrows the address list to the
 * addresses that reached it. The list is that same peers one address at a
 * time; this is their shape at once, which is what an incident asks first:
 * is this the internet, and what is it hitting?
 *
 * Before the first read the lines stand at the height they will have: the
 * three places and as many programs as the last visit had.
 */
export function ConnectionsReadings({
  data,
  loading,
  internetOnly,
  onInternet,
  onProgram,
}: {
  data: Connections | undefined
  loading: boolean
  internetOnly: boolean
  onInternet: () => void
  onProgram: (name: string) => void
}) {
  const { places, programs } = useMemo(() => foldPeers(data?.peers ?? []), [data?.peers])
  const history = useReadings(data, places)
  // How many programs the last read said, kept for the next visit: the
  // lines wait at the height they had.
  const [drawn, setDrawn] = useViewState("network.connections.programs", 4)
  const rows = Math.max(1, Math.min(programs.length, PROGRAMS + 1))
  useEffect(() => {
    if (data && rows !== drawn) setDrawn(rows)
  }, [data, rows, drawn, setDrawn])
  const waiting = loading && !data
  const shown = programs.slice(0, PROGRAMS)
  const hidden = programs.length - shown.length

  return (
    <div
      data-slot="connections-readings"
      data-loading={waiting || undefined}
      className="flex min-w-0 flex-col gap-8 max-sm:order-last"
    >
      <Panel plain aria-label="Where the callers are">
        <PanelHeader
          title="Where the callers are"
          actions={
            data && (
              <span className="numeric text-hint text-muted-foreground">
                {/* Listening goes to the page that names each socket: this
                    page is who arrived, that one is what was open for them. */}
                <Link
                  href={portsHref({})}
                  // Its words first, then where it leads (WCAG 2.5.3).
                  aria-label={`${data.listening} listening ports`}
                  className={INLINE_LINK}
                >
                  {data.listening} listening
                </Link>{" "}
                · {data.loopback} on loopback
              </span>
            )
          }
        />
        <PanelBody>
          <ReadingLines>
            {waiting
              ? PLACES.map((place) => <WaitingLine key={place.kind} />)
              : places.map((place) => (
                  <PlaceLine
                    key={place.kind}
                    place={place}
                    values={history.places[place.kind] ?? []}
                    pressed={place.kind === "internet" && internetOnly}
                    onPress={
                      place.kind === "internet" && place.peers.length > 0 ? onInternet : undefined
                    }
                  />
                ))}
          </ReadingLines>
        </PanelBody>
      </Panel>
      <Panel plain aria-label="What they reached">
        <PanelHeader title="What they reached" count={data ? programs.length : undefined} />
        <PanelBody>
          {!waiting && programs.length === 0 ? (
            <p className="text-hint text-muted-foreground">Nothing reached.</p>
          ) : (
            <ReadingLines>
              {waiting
                ? Array.from({ length: drawn }, (_, i) => <WaitingLine key={i} />)
                : shown.map((program) => (
                    <ProgramLine key={program.key} program={program} onProgram={onProgram} />
                  ))}
              {!waiting && hidden > 0 && (
                <ReadingLine
                  mark={
                    <WireMark tone="neutral" size="md">
                      <span className="numeric text-hint">+{hidden}</span>
                    </WireMark>
                  }
                  name="More"
                  hint={programs
                    .slice(PROGRAMS)
                    .map((p) => p.name)
                    .join(", ")}
                >
                  {plural(hidden, "more program")}
                </ReadingLine>
              )}
            </ReadingLines>
          )}
        </PanelBody>
      </Panel>
    </div>
  )
}

/** A place's words, as the list's chips and the section's head say them. */
const PLACE_WORD: Partial<Record<NetworkKind, string>> = {
  internet: "from the internet",
  tailscale: "on the tailnet",
  local: "on a local network",
}

function PlaceLine({
  place,
  values,
  pressed,
  onPress,
}: {
  place: Place
  values: number[]
  pressed: boolean
  onPress?: () => void
}) {
  const Glyph = NETWORK_GLYPH[place.kind]
  const quiet = place.peers.length === 0
  const busiest = place.peers.slice(0, 2).map((p) => p.address)
  const rest = place.peers.length - busiest.length
  const press = onPress
    ? {
        onPress,
        label: pressed ? "Show every address" : "Show only the addresses from the internet",
      }
    : {}
  return (
    <ReadingLine
      {...press}
      mark={
        <WireMark tone={quiet ? "neutral" : "logo"} size="md">
          {place.kind === "tailscale" ? <ProductGlyph id="tailscale" /> : <Glyph aria-hidden />}
        </WireMark>
      }
      name={place.title}
      hint={
        quiet ? (
          `nobody ${PLACE_WORD[place.kind] ?? ""}`.trim()
        ) : (
          <span className="font-mono" title={place.peers.map((p) => p.address).join(", ")}>
            {busiest.join(", ")}
            {rest > 0 && <span className="ml-1.5 font-sans">+{rest}</span>}
          </span>
        )
      }
      trend={
        <TileTrend
          values={values}
          label={`Addresses on ${place.title} since the page opened`}
          color="var(--chart-2)"
        />
      }
    >
      {quiet ? (
        <span className="text-muted-foreground">Nobody</span>
      ) : (
        <span className="numeric" data-node={`place:${place.kind}`}>
          {plural(place.peers.length, "address", "addresses")} · {plural(place.sockets, "socket")}
        </span>
      )}
    </ReadingLine>
  )
}

function ProgramLine({
  program,
  onProgram,
}: {
  program: Program
  onProgram: (name: string) => void
}) {
  const product = processProduct(program.name)
  return (
    <ReadingLine
      onPress={() => onProgram(program.name)}
      // The press lies over the line's counts, its first words (WCAG 2.5.3).
      label={`${plural(program.sockets, "socket")} · ${program.active} active, show the addresses connected to ${program.name}`}
      mark={
        <WireMark tone="logo" size="md">
          {hasProductLogo(product) ? <ProductGlyph id={product} /> : <Servers aria-hidden />}
        </WireMark>
      }
      name={
        <span className="numeric">
          {plural(program.sockets, "socket")} · {program.active} active
        </span>
      }
      hint={
        <span className="font-mono">
          {program.ports.slice(0, 4).map((p, i) => (
            <span key={p}>
              {i > 0 && <span className="text-muted-foreground">, </span>}
              <span className="text-muted-foreground">:</span>
              <span className="text-tag-pink">{p}</span>
            </span>
          ))}
          {program.ports.length > 4 && (
            <span className="ml-1 font-sans">+{program.ports.length - 4}</span>
          )}
        </span>
      }
    >
      <span data-node={`program:${program.key}`}>{program.name}</span>
    </ReadingLine>
  )
}

/** A line before the first read, at a line's own height. */
function WaitingLine() {
  return (
    <ReadingLine
      mark={<ReadingMark glyph={Servers} className="opacity-40" />}
      name={<Bone className="w-20" />}
      hint={<Bone className="w-32" />}
    >
      <NoReading>
        <Bone className="w-28" />
      </NoReading>
    </ReadingLine>
  )
}

type Readings = { total: number[]; places: Partial<Record<NetworkKind, number[]>> }

/** Every read's counts since the page opened, at most an hour of them. */
function useReadings(data: Connections | undefined, places: Place[]): Readings {
  const [history, setHistory] = useState<Readings>({ total: [], places: {} })
  useEffect(() => {
    if (!data) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- appending a read, not deriving from props
    setHistory((previous) => {
      const next: Readings = { total: [...previous.total.slice(-359), data.total], places: {} }
      for (const kind of ["internet", "tailscale", "local"] as const) {
        const count = places.find((p) => p.kind === kind)?.peers.length ?? 0
        next.places[kind] = [...(previous.places[kind] ?? []).slice(-359), count]
      }
      return next
    })
  }, [data, places])
  return history
}
