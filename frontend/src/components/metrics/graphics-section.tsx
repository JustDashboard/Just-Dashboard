"use client"

import { useMemo, useState } from "react"
import { bytes, percent } from "@/lib/format"
import type { GPU, GPUProcess, MetricEvent } from "@/lib/types"
import { useGPUHistory } from "@/hooks/use-metrics-history"
import type { MetricsPoint } from "@/lib/metrics/store"
import type { MetricsWindow } from "@/lib/metrics/range"
import { csvColumns, rowsToCsv } from "@/lib/metrics/export"
import {
  gpuHistoryRows,
  gpuMeasures,
  gpuMeta,
  gpuProcessRanking,
  gpuTile,
  gpuTrend,
  liveGpuRows,
  withGpuColumns,
  type GPURow,
  type GPUSeriesMeta,
} from "@/lib/metrics/gpu"
import { Section } from "@/components/section"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ChartPanel } from "@/components/chart-panel"
import { HeadReading } from "@/components/metrics/chart-reading"
import { RankList } from "@/components/rank-list"
import { ReadingLevel, ReadingLine, ReadingMark } from "@/components/reading-line"
import { Monitoring } from "@/components/icons"
import { utilisationTone } from "@/components/meter"
import { LiveFigure } from "@/components/live-figure"
import { TileTrend } from "@/components/sparkline"
import type { Series } from "@/components/metrics/metric-chart"

/*
 * The Graphics section of /metrics, and the one reading it adds to Resources.
 *
 * Everything here is drawn only where the server has a GPU, and each chart
 * only where some card's driver measures its figure: an Intel card, whose
 * driver gives no busy figure, is named in the list of cards and draws no
 * empty utilisation chart. On a server without a GPU the page asks for
 * nothing and renders exactly as it did.
 */

export type Graphics = {
  cards: GPU[]
  processes: GPUProcess[]
  rows: GPURow[]
  series: GPUSeriesMeta[]
}

const NO_CARDS: GPU[] = []
const NO_PROCESSES: GPUProcess[] = []
const NONE: Graphics = { cards: NO_CARDS, processes: NO_PROCESSES, rows: [], series: [] }

const PERCENT_DOMAIN: [number, number] = [0, 100]
const FROM_ZERO: [number, string] = [0, "auto"]
const fmtPercent0 = (v: number) => percent(v, 0)
const fmtCelsius = (v: number) => `${Math.round(v)}°C`

/**
 * The cards on the newest frame, with their rows over the page's window: the
 * live frames on the live feed, the record on a range. `paused` holds the
 * rows on screen while the live feed is paused, as the page does for its own.
 */
export function useGraphics(
  win: MetricsWindow,
  live: boolean,
  history: MetricsPoint[],
  cards: GPU[] | undefined,
  processes: GPUProcess[] | undefined,
  paused: boolean,
): Graphics {
  const list = cards?.length ? cards : NO_CARDS
  const recorded = useGPUHistory(win, list.length > 0)
  // The series follow the set of cards, not each frame's figures, so the
  // memoised charts are not handed a new identity every two seconds.
  const signature = list.map((g) => `${g.id}\u0000${g.name}`).join("\u0001")
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the series follow the set of cards, which the signature says
  const liveSeries = useMemo(() => gpuMeta(list), [signature])
  const current = useMemo(() => {
    if (list.length === 0) return NONE
    if (live) {
      const { rows, series } = liveGpuRows(history, liveSeries)
      return { cards: list, processes: processes ?? NO_PROCESSES, rows, series }
    }
    // Before the record has a sample of them, the cards still name the
    // charts' lines, and the charts say why they are empty.
    const record = recorded.gpus ? gpuHistoryRows(recorded.gpus) : null
    const rows = record?.rows ?? []
    const series = record?.series.length ? record.series : liveSeries
    return { cards: list, processes: processes ?? NO_PROCESSES, rows, series }
  }, [list, live, history, liveSeries, processes, recorded.gpus])

  const [held, setHeld] = useState<Graphics | null>(null)
  if (paused && held === null) setHeld(current)
  if (!paused && held !== null) setHeld(null)
  return paused && held ? held : current
}

/** The page's rows as CSV, with each card's figures as columns where there are cards. */
export function metricsCsv(rows: { ts: number }[], graphics: Graphics): string {
  const merged = withGpuColumns(rows, graphics, csvColumns(rows))
  return rowsToCsv(merged.rows, merged.columns)
}

/** The Resources run's GPU reading: the busiest card, over its line on the window. */
export function GraphicsReading({ graphics, over }: { graphics: Graphics; over: string }) {
  const tile = gpuTile(graphics.cards)
  const color = graphics.series[0]?.color ?? "var(--chart-3)"
  const trend = gpuTrend(graphics.rows, graphics.series)
  const memShare =
    tile.memoryUsed !== null && tile.memoryTotal ? (tile.memoryUsed / tile.memoryTotal) * 100 : null
  const tone = tile.busy !== null ? utilisationTone(tile.busy) : "default"
  return (
    <ReadingLine
      mark={<ReadingMark tone={tone} hue={color} glyph={Monitoring} />}
      name="GPU"
      hint={tile.hint}
      trend={
        trend.length >= 2 ? (
          <TileTrend values={trend} max={100} color={color} label={`GPU over ${over}`} />
        ) : tile.busy !== null ? (
          <ReadingLevel value={tile.busy} tone={tone} label="GPU" />
        ) : undefined
      }
    >
      {tile.busy !== null ? (
        <>
          <span className="numeric">
            <LiveFigure value={tile.busy} decimals={0} unit="%" />
          </span>{" "}
          busy
        </>
      ) : (
        <span className="text-muted-foreground">Busy not measured</span>
      )}
      {memShare !== null && (
        <span className="numeric text-muted-foreground"> · {percent(memShare, 0)} memory</span>
      )}
    </ReadingLine>
  )
}

/** One series per card for the figure `suffix` names, with its peak on a range. */
function seriesFor(meta: GPUSeriesMeta[], suffix: string, area: boolean): Series[] {
  return meta.map((m) => ({
    key: `${m.key}${suffix}`,
    label: m.label,
    color: m.color,
    kind: area ? "area" : "line",
    peakKey: `${m.key}${suffix}Peak`,
  }))
}

export function GraphicsSection({
  graphics,
  events,
  onZoom,
  showPeaks,
  note,
}: {
  graphics: Graphics
  events: MetricEvent[]
  onZoom: (from: number, to: number) => void
  showPeaks: boolean
  note: string
}) {
  const { cards, series, rows } = graphics
  const measures = gpuMeasures(cards)
  const one = series.length === 1
  const utilSeries = useMemo(() => seriesFor(series, "u", one), [series, one])
  const memSeries = useMemo(() => seriesFor(series, "m", one), [series, one])
  const tempSeries = useMemo(() => seriesFor(series, "t", false), [series])
  if (cards.length === 0) return null

  const colorOf = new Map(series.map((s) => [s.id, s.color]))
  const labelOf = new Map(series.map((s) => [s.id, s.label]))
  const head = (pick: (g: GPU) => string | null, label: string) =>
    cards.flatMap((g) => {
      const value = pick(g)
      if (value === null) return []
      return [
        { label: one ? label : (labelOf.get(g.id) ?? g.name), value, color: colorOf.get(g.id) },
      ]
    })

  return (
    <Section title="Graphics" count={cards.length > 1 ? `${cards.length} GPUs` : undefined}>
      <div className="grid gap-8 lg:grid-cols-2 [&>*]:min-w-0" data-testid="graphics">
        {measures.utilization && (
          <ChartPanel
            plain
            title="GPU utilisation"
            actions={
              <HeadReading
                items={head(
                  (g) => (g.utilizationPercent === null ? null : percent(g.utilizationPercent, 0)),
                  "busy",
                )}
              />
            }
            rows={rows}
            series={utilSeries}
            unit="%"
            domain={PERCENT_DOMAIN}
            format={fmtPercent0}
            events={events}
            onZoom={onZoom}
            showPeaks={showPeaks}
            note={note}
            height={180}
          />
        )}
        {measures.memory && (
          <ChartPanel
            plain
            title="GPU memory"
            actions={
              <HeadReading
                items={head(
                  (g) =>
                    g.memoryUsed === null || !g.memoryTotal
                      ? null
                      : `${bytes(g.memoryUsed)} of ${bytes(g.memoryTotal, 0)}`,
                  "used",
                )}
              />
            }
            rows={rows}
            series={memSeries}
            unit="%"
            domain={PERCENT_DOMAIN}
            format={fmtPercent0}
            events={events}
            onZoom={onZoom}
            showPeaks={showPeaks}
            note={note}
            height={180}
          />
        )}
        {measures.temperature && (
          <ChartPanel
            plain
            title="GPU temperature"
            actions={
              <HeadReading
                items={head((g) => (g.tempC === null ? null : fmtCelsius(g.tempC)), "now")}
              />
            }
            rows={rows}
            series={tempSeries}
            format={fmtCelsius}
            domain={FROM_ZERO}
            events={events}
            onZoom={onZoom}
            showPeaks={showPeaks}
            note={note}
            height={180}
          />
        )}
        <div className="flex min-w-0 flex-col gap-8">
          <GraphicsCards cards={cards} series={series} power={measures.power} />
          <GraphicsProcesses graphics={graphics} />
        </div>
      </div>
    </Section>
  )
}

/**
 * Each card by name and address, with its power where the driver reads it.
 * A card whose driver reads nothing at all is still named here, which is how
 * an Intel card is on the page at all.
 */
function GraphicsCards({
  cards,
  series,
  power,
}: {
  cards: GPU[]
  series: GPUSeriesMeta[]
  power: boolean
}) {
  const meta = new Map(series.map((s) => [s.id, s]))
  return (
    <Panel plain>
      <PanelHeader title="Cards" />
      <PanelBody>
        <RankList
          items={cards.map((g) => ({
            key: g.id,
            label: meta.get(g.id)?.label ?? g.name,
            mono: false,
            swatch: cards.length > 1 ? meta.get(g.id)?.color : undefined,
            hint: g.pciAddress,
            title: g.id,
            value: cardReading(g, power),
          }))}
        />
      </PanelBody>
    </Panel>
  )
}

function cardReading(g: GPU, power: boolean): string {
  if (power && g.powerW !== null) {
    return g.powerLimitW
      ? `${Math.round(g.powerW)} of ${Math.round(g.powerLimitW)} W`
      : `${Math.round(g.powerW)} W`
  }
  if (g.utilizationPercent === null && g.memoryUsed === null && g.tempC === null) {
    return "not measured"
  }
  return ""
}

/** The processes holding the cards' memory, largest first, each a way to its page. */
function GraphicsProcesses({ graphics }: { graphics: Graphics }) {
  const ranked = gpuProcessRanking(graphics.processes, graphics.cards)
  if (ranked.length === 0) return null
  return (
    <Panel plain>
      <PanelHeader title="On the GPU" />
      <PanelBody>
        <RankList
          items={ranked.map((p) => ({
            key: String(p.pid),
            label: p.name || `PID ${p.pid}`,
            hint: p.card ? `${p.pid} · ${p.card}` : String(p.pid),
            href: `/processes/${p.pid}`,
            title: `Open ${p.name || `PID ${p.pid}`}`,
            value: bytes(p.memory),
          }))}
        />
      </PanelBody>
    </Panel>
  )
}
