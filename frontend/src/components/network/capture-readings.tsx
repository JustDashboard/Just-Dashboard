"use client"

import { File, Filter } from "@/components/icons"
import { ProductGlyph } from "@/components/product-logo"
import { WireMark } from "@/components/wire/wire"
import { ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { bytes, plural } from "@/lib/format"
import { captureFinished, type CaptureRun } from "@/lib/network/captures"
import { captureFilter, familyWord } from "@/lib/network/runs-view"
import type { NetworkLink } from "@/lib/types"
import { cn } from "@/lib/utils"
import { interfaceMark } from "./diagnostic-marks"

/**
 * A capture as the thing it is, in three lines: the interface it listened
 * on, the filter its packets passed, and the file they landed in with what
 * the kernel dropped. Amber where the record says the evidence is
 * incomplete. A wiring picture of the three until 0.9.22 (#721).
 */
export function CaptureReadings({
  run,
  links,
  className,
}: {
  run: CaptureRun
  /** The server's devices, for the interface's own mark. */
  links?: NetworkLink[]
  className?: string
}) {
  const device = interfaceMark(run.request.interface, links)
  const DeviceGlyph = device.glyph
  const { request, result } = run
  const filter = captureFilter(request)
  const running = run.status === "running"
  const finished = captureFinished(run)
  const kept = finished && Boolean(result?.artifactAvailable)
  const drops = result?.kernelDropped
  const narrowed = Boolean(request.source || request.destination)
  return (
    <ReadingLines data-slot="capture-readings" className={className}>
      <ReadingLine
        mark={
          <WireMark tone="logo" size="md">
            {device.product ? <ProductGlyph id={device.product} /> : <DeviceGlyph aria-hidden />}
          </WireMark>
        }
        name="Interface"
        hint={
          <>
            {familyWord(request.family)}
            {/* Said only when it is news: the device was replaced or
                changed while the capture ran. */}
            {finished && result && !result.identityVerified && (
              <span className="text-warning"> · changed while capturing</span>
            )}
          </>
        }
      >
        <span className="font-mono">{request.interface}</span>
      </ReadingLine>
      <ReadingLine
        mark={<ReadingMark glyph={Filter} hue="var(--chart-2)" />}
        name="Filter"
        hint={
          narrowed ? (
            <span className="font-mono">
              from {filter.from} to {filter.to}
            </span>
          ) : (
            "any address"
          )
        }
      >
        {filter.title}
      </ReadingLine>
      <ReadingLine
        mark={
          <WireMark tone={kept || running ? "logo" : "neutral"} size="md">
            <File aria-hidden />
          </WireMark>
        }
        name={kept ? "PCAP" : running ? "Writing PCAP" : "No PCAP kept"}
        hint={
          // The drops are a reading of what was captured; with nothing
          // captured the line says the limit it was held to.
          result ? (
            <span className={cn("numeric", (drops === undefined || drops > 0) && "text-warning")}>
              {drops === undefined ? "kernel drops unknown" : plural(drops, "kernel drop")}
            </span>
          ) : (
            <span className="numeric">up to {bytes(request.maxBytes)}</span>
          )
        }
      >
        <span className="numeric">
          {result
            ? `${plural(result.packets, "packet")} · ${bytes(result.bytes)}`
            : finished
              ? "Nothing kept"
              : "Nothing yet"}
        </span>
      </ReadingLine>
    </ReadingLines>
  )
}
