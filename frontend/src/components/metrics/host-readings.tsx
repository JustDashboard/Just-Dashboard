"use client"

import { Connection, Cpu, Database, Gauge, Layers } from "@/components/icons"
import { CoreBars, HUE, LiveBytes, LiveFigure } from "@/components/live-figure"
import { NoReading, ReadingLevel, ReadingLine, ReadingMark } from "@/components/reading-line"
import { bytes, percent, plural, rate } from "@/lib/format"
import type { Snapshot } from "@/lib/types"
import { cpuModes } from "./cpu-modes"
import { hostResourceValues } from "./host-resource-values"

/**
 * These five live host readings take one frame. Overview adds links and picks
 * its own filesystems. Metrics supplies comparisons from its selected range
 * and adds any graphics cards after these lines.
 */
export function HostReadings({
  snapshot,
  href,
  comparisons,
}: { snapshot: Snapshot } & (
  | { href: string; comparisons?: never }
  | { href?: never; comparisons: Record<keyof typeof HUE, React.ReactNode> }
)) {
  const { cpu, memory, load, network, disk } = hostResourceValues(snapshot)
  const { modes, cores, loadAvg5, loadAvg15 } = snapshot.cpu
  const line = (name: string) => ({ name, href, label: href ? `${name} on Metrics` : undefined })
  const missing = <NoReading>Not reported</NoReading>
  return (
    <>
      <ReadingLine
        {...line("CPU")}
        mark={<ReadingMark tone={cpu?.tone} hue={HUE.cpu} glyph={Cpu} />}
        hint={
          cpu && (
            <>
              {modes
                ? cpuModes(modes)
                : comparisons
                  ? `${cores} cores`
                  : `load ${snapshot.cpu.loadAvg1.toFixed(2)}`}
              {modes && modes.steal >= 1 ? (
                <span className="numeric font-medium text-destructive">
                  {" · "}
                  {percent(modes.steal, 0)} steal
                </span>
              ) : (
                comparisons?.cpu
              )}
            </>
          )
        }
        meter={comparisons && cpu && <ReadingLevel value={cpu.value} tone={cpu.tone} label="CPU" />}
      >
        {cpu ? (
          <>
            <span className="numeric">
              <LiveFigure value={cpu.value} decimals={1} unit="%" />
            </span>{" "}
            busy
            <span className="ml-2 inline-flex align-[-2px] @max-3xs/readings:max-w-[calc(100%-0.5rem)] [&>span]:h-3.5 @max-3xs/readings:[&>span]:min-w-0">
              <CoreBars cores={snapshot.cpu.perCore} color={HUE.cpu} />
            </span>
          </>
        ) : (
          missing
        )}
      </ReadingLine>
      <ReadingLine
        {...line("Memory")}
        mark={<ReadingMark tone={memory?.tone} hue={HUE.mem} glyph={Layers} />}
        hint={
          memory && (
            <>
              {`${percent(memory.usedPercent, 0)} used · ${bytes(memory.cached)} cached`}
              {comparisons?.mem}
            </>
          )
        }
        meter={
          memory && <ReadingLevel value={memory.usedPercent} tone={memory.tone} label="Memory" />
        }
      >
        {memory ? (
          <>
            <span className="numeric">
              <LiveBytes value={memory.available} />
            </span>{" "}
            free
          </>
        ) : (
          missing
        )}
      </ReadingLine>
      <ReadingLine
        {...line("Load")}
        mark={<ReadingMark tone={load?.tone} hue={HUE.load} glyph={Gauge} />}
        hint={
          load && (
            <>
              {`${loadAvg5.toFixed(2)} · ${loadAvg15.toFixed(2)} over 5 and 15 min`}
              {comparisons?.load}
            </>
          )
        }
        meter={
          comparisons &&
          load && <ReadingLevel value={load.perCore * 100} tone={load.tone} label="Load" />
        }
      >
        {load ? (
          <>
            <span className="numeric">
              <LiveFigure value={load.value} decimals={2} />
              {", "}
              {load.perCore.toFixed(2)}
            </span>{" "}
            a core
          </>
        ) : (
          missing
        )}
      </ReadingLine>
      <ReadingLine
        {...line("Network")}
        mark={<ReadingMark hue={HUE.net} glyph={Connection} />}
        hint={
          network && (
            <>
              {rate(network.tx)} out
              {comparisons
                ? ` · ${network.up < snapshot.net.length ? `${network.up} of ` : ""}${plural(snapshot.net.length, "interface")} up`
                : snapshot.sockets && ` · ${snapshot.sockets.tcpInUse} TCP sockets`}
              {comparisons?.net}
            </>
          )
        }
      >
        {network ? (
          <>
            <span className="numeric">
              <LiveBytes value={network.rx} suffix="/s" />
            </span>{" "}
            in
          </>
        ) : (
          missing
        )}
      </ReadingLine>
      <ReadingLine
        {...line("Disk I/O")}
        mark={<ReadingMark tone={disk?.tone} hue={HUE.disk} glyph={Database} />}
        hint={
          disk && (
            <>
              {comparisons
                ? `${Math.round(disk.reads)}/s reads · ${Math.round(disk.writes)}/s writes · ${disk.await.toFixed(1)} ms`
                : `${rate(disk.read)} read · ${rate(disk.write)} write`}
              {comparisons?.disk}
            </>
          )
        }
        meter={
          comparisons &&
          disk && <ReadingLevel value={disk.busy} tone={disk.tone} label="Disk busy" />
        }
      >
        {disk ? (
          <>
            <span className="numeric">
              <LiveBytes value={disk.read + disk.write} suffix="/s" />
            </span>
            {comparisons && (
              <span className="numeric text-muted-foreground"> · {disk.busy.toFixed(0)}% busy</span>
            )}
          </>
        ) : (
          missing
        )}
      </ReadingLine>
    </>
  )
}
