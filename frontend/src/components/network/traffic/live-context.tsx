"use client"

import { PanelHeader } from "@/components/panel"
import { ArrowUpDown, Monitoring, Stopwatch } from "@/components/icons"
import { WireMark } from "@/components/wire/wire"
import { NoReading, ReadingLine, ReadingLines } from "@/components/reading-line"
import { TextShimmer } from "@/components/ui/text-shimmer"
import type { LiveTraffic } from "@/components/network/use-live-traffic"
import { packetWords, roundTripWords, tcpWords } from "./words"

/**
 * What the byte rates cannot say on their own, over the same two-second
 * steps: the uplink's packets, and how TCP is faring — the share of what it
 * sent that had to be sent again, and its own round-trip estimate on the
 * host's live sockets. Every figure is something the kernel measured on real
 * traffic; nothing here is a probe.
 *
 * Each measure has its own reading and context. Enlarged text on a
 * narrow phone can use the full width beneath the mark for both.
 */
export function LiveContext({ live, uplink }: { live: LiveTraffic; uplink: string | undefined }) {
  const points = uplink ? live.series[uplink] : undefined
  const packets = packetWords(points?.at(-1))
  const tcp = tcpWords({
    tcp: live.tcp,
    tcpError: live.tcpError,
    stepSeconds: live.stepSeconds,
  })
  const trips = roundTripWords(live.latency)
  const waiting = live.now === 0 && !live.error
  return (
    <section className="min-w-0">
      <PanelHeader plain title="Live on this server" />
      <ReadingLines reflow aria-label="Live context" role="group">
        <ReadingLine
          wrap
          mark={
            <WireMark size="md" hue="var(--chart-1)">
              <ArrowUpDown />
            </WireMark>
          }
          name={uplink ? <>Packets on {uplink}</> : "Packets"}
          hint={waiting ? undefined : packets.hint}
        >
          {waiting ? (
            <TextShimmer>Reading the uplink…</TextShimmer>
          ) : (
            (packets.reading ?? <NoReading>No reading yet</NoReading>)
          )}
        </ReadingLine>
        <ReadingLine
          wrap
          mark={
            tcp.warning ? (
              <WireMark size="md" tone="warning" shape="round">
                <Monitoring />
              </WireMark>
            ) : (
              <WireMark size="md" hue="var(--chart-3)">
                <Monitoring />
              </WireMark>
            )
          }
          name="TCP health"
          hint={waiting ? undefined : tcp.hint}
        >
          {waiting ? (
            <TextShimmer>Reading TCP&rsquo;s counters…</TextShimmer>
          ) : (
            (tcp.reading ?? <NoReading>Nothing sent yet</NoReading>)
          )}
        </ReadingLine>
        <ReadingLine
          wrap
          mark={
            <WireMark size="md" hue="var(--chart-2)">
              <Stopwatch />
            </WireMark>
          }
          className="xl:col-span-full"
          name={<>Round trips{trips.age && ` · ${trips.age}`}</>}
          hint={waiting ? undefined : trips.hint}
        >
          {waiting ? (
            <TextShimmer>Measuring round trips…</TextShimmer>
          ) : (
            (trips.reading ?? <NoReading>No timing yet</NoReading>)
          )}
        </ReadingLine>
      </ReadingLines>
    </section>
  )
}
