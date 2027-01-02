"use client"

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
  type SVGProps,
  type TouchEvent,
} from "react"
import {
  clearCrosshair,
  getCrosshair,
  getServerCrosshair,
  pinCrosshair,
  setCrosshair,
  subscribeCrosshair,
} from "@/lib/metrics/crosshair"
import { areaPath, linePath, type Point } from "@/lib/metrics/plot-path"
import {
  extentOf,
  merged,
  place,
  ticksWithRoom,
  valueScale,
  type Bound,
  type Tick,
} from "@/lib/metrics/plot-scale"
import { LABEL_HEIGHT, LABEL_SIZE, rulerIn, type Ruler } from "@/lib/metrics/plot-text"
import type { ChartRowLike, Series } from "@/components/metrics/metric-chart"
import { plotHeld } from "@/components/metrics/plot-held"

/*
 * The drawing of one chart: the grid, the curves, the scales beside them and
 * what the pointer does on them.
 *
 * It is a few SVG elements written in one pass. Where everything stands is
 * worked out from the box and the rows before anything is drawn, so the page is
 * never asked to lay itself out to find a label's width, and a chart is one
 * commit. What follows the pointer (the line under it, the dots, the readout)
 * is state of the face alone, and moving it leaves the curves as they are.
 */

/** Clear of the box's edges, and the strip under the plot that names the time. */
const EDGE = { left: 4, right: 8, top: 6 }
const TIME_STRIP = 30
/** From the plot to the middle of its nearest labels. */
const LABEL_GAP = 8
const VALUE_GAP = 5
const TIME_GAP = 44
/** The readout stands this far from the line it reads. */
const READOUT_GAP = 10

/**
 * The colour of an axis label: the page's muted ink, which small words can be
 * read in on a group and which follows a reader who asks for more contrast.
 */
const LABEL_INK = "var(--muted-foreground)"

const FROM_ZERO: [Bound, Bound] = [0, "auto"]

type Box = { width: number; height: number; ruler: Ruler }

/** A line across the plot at a value, or up it at an instant. */
export type PlotThreshold = { value: number; label: string; tone?: "warning" | "danger" }
export type PlotMark = { ts: number; color: string }

type Shape = {
  rows: ChartRowLike[]
  series: Series[]
  showPeaks: boolean
  stacked: boolean
  domain?: [Bound, Bound]
  yTicks?: number[]
  axisWidth?: number
  timeLabel: (ts: number) => string
  valueLabel: (value: number) => string
}

type Curve = {
  key: string
  color: string
  /** The series whose gradient fills it. */
  fillOf: string
  peak: boolean
  area: boolean
  points: Point[]
  base: number | Point[]
}

type Layout = {
  left: number
  right: number
  top: number
  bottom: number
  /** Each row's place across. */
  xs: number[]
  times: Tick[]
  values: Tick[]
  grid: number[]
  curves: Curve[]
  /** Where a value stands, and nothing for one the scale does not reach. */
  yOf: (value: number) => number | undefined
}

/** Where every part of the chart stands in its box. */
function layOut(shape: Shape, box: Box): Layout {
  const { rows, series, showPeaks, stacked } = shape
  const top = EDGE.top
  const bottom = Math.max(box.height - TIME_STRIP, top)

  const layers = stacked ? series.filter((s) => s.stack !== undefined) : []
  const alone = series.filter((s) => !layers.includes(s))
  const peaks = showPeaks ? series.flatMap((s) => (s.peakKey ? [s.peakKey] : [])) : []
  const stacks = stackOf(rows, layers)
  const scale = valueScale(
    shape.domain ?? FROM_ZERO,
    merged(stacks.extent, extentOf(rows, [...peaks, ...alone.map((s) => s.key)])),
  )
  const y = (value: number) => (scale ? place(value, scale.from, scale.to, bottom, top) : bottom)

  const values = scale
    ? ticksWithRoom(
        (shape.yTicks ?? scale.ticks).map((value) => ({ value, at: y(value) })),
        () => LABEL_HEIGHT,
        box.height,
        0,
        VALUE_GAP,
      )
    : []
  const widest = Math.max(0, ...values.map((t) => box.ruler.drawn(shape.valueLabel(t.value))))
  const left = EDGE.left + (shape.axisWidth ?? Math.round(widest + LABEL_GAP))
  const right = Math.max(box.width - EDGE.right, left)

  const first = rows[0]?.ts ?? 0
  const last = rows[rows.length - 1]?.ts ?? 0
  const xs = rows.map((row) => place(row.ts, first, last, left, right))
  const times = ticksWithRoom(
    rows.map((row, i) => ({ value: row.ts, at: xs[i] })),
    (ts) => box.ruler.width(shape.timeLabel(ts)),
    0,
    box.width,
    TIME_GAP,
  )

  const reads = (key: string): Point[] =>
    rows.map((row, i) => {
      const value = row[key]
      return { x: xs[i], y: typeof value === "number" ? y(value) : null }
    })
  const ground = scale ? y(scale.to < 0 ? scale.to : Math.max(scale.from, 0)) : bottom
  const curves: Curve[] = []
  // Peaks first, so the mean is drawn on top of the envelope it lives inside
  // rather than under it.
  for (const s of series) {
    if (!showPeaks || !s.peakKey) continue
    const { key, color, peakKey } = s
    const points = reads(peakKey)
    curves.push({ key: peakKey, color, fillOf: key, peak: true, area: true, points, base: ground })
  }
  for (const s of series) {
    const { key, color } = s
    const area = s.kind === "area" || stacked
    const layer = stacks.layers.get(key)
    const at = (edge: number[]) => (_: ChartRowLike, i: number) => ({
      x: xs[i],
      y: typeof rows[i][key] === "number" ? y(edge[i]) : null,
    })
    curves.push({
      key,
      color,
      fillOf: key,
      peak: false,
      area,
      points: layer ? rows.map(at(layer.top)) : reads(key),
      base: layer ? rows.map(at(layer.base)) : ground,
    })
  }

  return {
    left,
    right,
    top,
    bottom,
    xs,
    times,
    values,
    // The plot is closed above and below, whether or not a label had room there.
    grid: [...new Set([bottom, ...values.map((t) => y(t.value)), top])],
    curves,
    yOf: (value) => (scale && value >= scale.from && value <= scale.to ? y(value) : undefined),
  }
}

/** Each layer of a stack over the ones before it. A missing reading adds nothing. */
function stackOf(rows: ChartRowLike[], layers: Series[]) {
  const out = new Map<string, { base: number[]; top: number[] }>()
  const reached = new Map<string, number[]>()
  let low = 0
  let high = 0
  for (const { key, stack = "" } of layers) {
    const base = reached.get(stack) ?? rows.map(() => 0)
    const top = rows.map((row, i) => {
      const value = row[key]
      const sum = base[i] + (typeof value === "number" ? value : 0)
      if (sum < low) low = sum
      if (sum > high) high = sum
      return sum
    })
    out.set(key, { base, top })
    reached.set(stack, top)
  }
  const extent: [number, number] | undefined = low === 0 && high === 0 ? undefined : [low, high]
  return { layers: out, extent }
}

type MetricPlotProps = Shape & {
  chartId: string
  stackStyle: "solid" | "edge"
  marks: PlotMark[]
  thresholds?: PlotThreshold[]
  /** Called with the dragged window. Absent disables zooming on this chart. */
  onZoom?: (from: number, to: number) => void
  /** What the readout says of the row under the pointer, or nothing. */
  readout: (row: ChartRowLike) => ReactNode
  /** False while the chart is out of reach of the view, when the plot holds still. */
  near: boolean
}

export const MetricPlot = memo(function MetricPlot(props: MetricPlotProps) {
  const [host, box] = usePlotBox()
  return (
    /* Positioned rather than `h-full`, and that is what makes the frame's
       floor work. A percentage height resolves against a *definite* parent;
       a flex item sized by `min-height` alone is not definite, so `h-full`
       collapsed to zero and nothing was drawn, on exactly the panels that
       stand alone in their row rather than stretching to a neighbour.
       Absolute positioning takes its height from the box it is in, whatever
       produced that box. */
    <div
      ref={host}
      data-slot="metric-plot"
      className="absolute inset-0 cursor-default text-xs select-none"
    >
      {box && box.width > 0 && box.height > 0 && <Drawing {...props} box={box} />}
    </div>
  )
}, plotHeld)

const boxes = new Map<Element, (box: Box) => void>()
let boxObserver: ResizeObserver | undefined

/**
 * The plot's box, in whole pixels, told by the browser once it has laid the
 * page out. One observer for every chart, so a page of them is told together
 * and draws in one commit.
 */
function usePlotBox() {
  const [box, setBox] = useState<Box | null>(null)
  const host = useCallback((element: HTMLElement | null) => {
    if (!element) return
    boxObserver ??= new ResizeObserver((entries) => {
      for (const { target, contentRect } of entries) {
        boxes.get(target)?.({
          width: Math.round(contentRect.width),
          height: Math.round(contentRect.height),
          ruler: rulerIn(target),
        })
      }
    })
    boxes.set(element, (next) =>
      setBox((was) =>
        was && was.width === next.width && was.height === next.height && was.ruler === next.ruler
          ? was
          : next,
      ),
    )
    boxObserver.observe(element)
    return () => {
      boxObserver?.unobserve(element)
      boxes.delete(element)
    }
  }, [])
  return [host, box] as const
}

/** The parts that change with the rows: each is written once per set of them. */
function Drawing({ box, ...props }: MetricPlotProps & { box: Box }) {
  const { rows, series, showPeaks, stacked, domain, yTicks, axisWidth, timeLabel, valueLabel } =
    props
  const { chartId, stackStyle, marks, thresholds, onZoom, readout } = props
  // React's ids carry colons, which are legal in an id attribute but a
  // nuisance the moment anything tries to read one back as a selector.
  const fillId = chartId.replace(/[^a-zA-Z0-9_-]/g, "")
  const layout = useMemo(
    () =>
      layOut(
        { rows, series, showPeaks, stacked, domain, yTicks, axisWidth, timeLabel, valueLabel },
        box,
      ),
    [rows, series, showPeaks, stacked, domain, yTicks, axisWidth, timeLabel, valueLabel, box],
  )
  const behind = useMemo(
    () => (
      <>
        <Grid layout={layout} />
        <Fills series={series} fillId={fillId} />
        <Areas layout={layout} fillId={fillId} stacked={stacked} stackStyle={stackStyle} />
      </>
    ),
    [layout, series, fillId, stacked, stackStyle],
  )
  const front = useMemo(
    () => (
      <>
        <References layout={layout} rows={rows} marks={marks} thresholds={thresholds} />
        <Lines layout={layout} />
      </>
    ),
    [layout, rows, marks, thresholds],
  )
  const labels = useMemo(
    () => (
      <Labels
        layout={layout}
        thresholds={thresholds}
        timeLabel={timeLabel}
        valueLabel={valueLabel}
      />
    ),
    [layout, thresholds, timeLabel, valueLabel],
  )
  return (
    <>
      <Face
        chartId={chartId}
        box={box}
        rows={rows}
        layout={layout}
        onZoom={onZoom}
        readout={readout}
        behind={behind}
        front={front}
        labels={labels}
      />
      <SyncedCrosshair chartId={chartId} rows={rows} layout={layout} />
    </>
  )
}

function Grid({ layout }: { layout: Layout }) {
  return (
    <g data-slot="plot-grid">
      {layout.grid.map((at) => (
        <line
          key={at}
          x1={layout.left}
          x2={layout.right}
          y1={at}
          y2={at}
          strokeDasharray="3 3"
          opacity={0.35}
          className="stroke-border/50"
        />
      ))}
    </g>
  )
}

/*
 * A fill that fades to nothing at the baseline rather than a flat wash of the
 * line's colour. At a constant 14% an area chart is a slab: the ink is heaviest
 * along the axis, furthest from the line the reader is actually following, and
 * two overlapping areas mix into a third colour that belongs to neither series.
 * A vertical ramp puts the density under the line and lets the one behind it
 * show through. Stacked series keep a solid fill: there the block *is* the
 * quantity.
 */
function Fills({ series, fillId }: { series: Series[]; fillId: string }) {
  return (
    <defs>
      {series.map((s) => (
        <linearGradient key={s.key} id={`${fillId}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={s.color} stopOpacity={0.32} />
          <stop offset="92%" stopColor={s.color} stopOpacity={0.02} />
        </linearGradient>
      ))}
    </defs>
  )
}

function Areas({
  layout,
  fillId,
  stacked,
  stackStyle,
}: {
  layout: Layout
  fillId: string
  stacked: boolean
  stackStyle: "solid" | "edge"
}) {
  const edged = stackStyle === "edge"
  return layout.curves.map(({ key, color, fillOf, peak, area, points, base }) => {
    if (!area) return null
    const layer = stacked && !peak
    const width = peak ? 1 : layer ? (edged ? 1.25 : 0) : 1.5
    const fill = layer ? color : `url(#${fillId}-${fillOf})`
    // The envelope is context for the mean, not a second series. It shares the
    // gradient so the two read as one shape, at a fraction of the density so
    // the line stays the subject.
    const fillOpacity = peak ? 0.4 : layer ? (edged ? 0.14 : 0.78) : 1
    const strokeOpacity = peak ? 0.4 : 1
    if (points.length === 1) {
      const ink = { fill, fillOpacity, stroke: color, strokeWidth: width, strokeOpacity }
      return <Reading key={key} point={points[0]} {...ink} />
    }
    return (
      <g key={key} data-slot="plot-area">
        <path d={areaPath(points, base)} fill={fill} fillOpacity={fillOpacity} />
        {width > 0 && (
          <path
            data-slot="plot-line"
            d={linePath(points)}
            fill="none"
            stroke={color}
            strokeWidth={width}
            strokeOpacity={strokeOpacity}
          />
        )}
      </g>
    )
  })
}

function Lines({ layout }: { layout: Layout }) {
  return layout.curves.map(({ key, color, area, points }) => {
    if (area) return null
    const ink = { stroke: color, strokeWidth: 1.5 }
    return points.length === 1 ? (
      <Reading key={key} point={points[0]} fill="white" {...ink} />
    ) : (
      <path key={key} data-slot="plot-line" d={linePath(points)} fill="none" {...ink} />
    )
  })
}

/** The first reading of a chart that has only just begun: no line runs through one point. */
function Reading({ point, ...ink }: { point: Point } & SVGProps<SVGCircleElement>) {
  return point.y === null ? null : <circle cx={point.x} cy={point.y} r={3} {...ink} />
}

/** Drawn before the lines, so a marker sits behind the data it explains. */
function References({
  layout,
  rows,
  marks,
  thresholds,
}: {
  layout: Layout
  rows: ChartRowLike[]
  marks: PlotMark[]
  thresholds?: PlotThreshold[]
}) {
  const { left, right, top, bottom } = layout
  return (
    <>
      {marks.map((mark, i) => {
        const at = instantX(layout, rows, mark.ts)
        return (
          <line
            key={`${mark.ts}-${i}`}
            data-slot="plot-mark"
            x1={at}
            x2={at}
            y1={bottom}
            y2={top}
            stroke={mark.color}
            strokeDasharray="2 3"
            strokeOpacity={0.75}
          />
        )
      })}
      {thresholds?.map((t) => {
        const at = layout.yOf(t.value)
        return (
          at !== undefined && (
            <line
              key={t.label}
              data-slot="plot-threshold"
              x1={left}
              x2={right}
              y1={at}
              y2={at}
              stroke={t.tone === "danger" ? "var(--destructive)" : "var(--warning)"}
              strokeDasharray="4 4"
              strokeOpacity={0.5}
            />
          )
        )
      })}
    </>
  )
}

function Labels({
  layout,
  thresholds,
  timeLabel,
  valueLabel,
}: {
  layout: Layout
  thresholds?: PlotThreshold[]
  timeLabel: (ts: number) => string
  valueLabel: (value: number) => string
}) {
  const { left, right, bottom, times, values } = layout
  return (
    <g fontSize={LABEL_SIZE} fill={LABEL_INK}>
      {thresholds?.map((t) => {
        const at = layout.yOf(t.value)
        return (
          at !== undefined && (
            <text
              key={t.label}
              x={right - VALUE_GAP}
              y={at + VALUE_GAP}
              dy="0.71em"
              textAnchor="end"
              className="fill-muted-foreground"
            >
              {t.label}
            </text>
          )
        )
      })}
      <g data-slot="plot-times" textAnchor="middle">
        {times.map((t) => (
          <text key={t.value} x={t.at} y={bottom + LABEL_GAP} dy="0.71em">
            {timeLabel(t.value)}
          </text>
        ))}
      </g>
      <g data-slot="plot-values" textAnchor="end">
        {values.map((t) => (
          <text key={t.value} x={left - LABEL_GAP} y={t.at} dy="0.355em">
            {valueLabel(t.value)}
          </text>
        ))}
      </g>
    </g>
  )
}

/** Where an instant of the window stands, between the rows as well as on them. */
function instantX(layout: Layout, rows: ChartRowLike[], ts: number): number {
  return place(ts, rows[0].ts, rows[rows.length - 1].ts, layout.left, layout.right)
}

/** The row nearest a place across, and nothing outside the plot. */
function rowAt(layout: Layout, x: number, y: number): number | null {
  const { left, right, top, bottom, xs } = layout
  if (!xs.length || x < left || x > right || y < top || y > bottom) return null
  let from = 0
  let to = xs.length - 1
  while (from < to) {
    const middle = (from + to) >> 1
    if (x <= (xs[middle] + xs[middle + 1]) / 2) to = middle
    else from = middle + 1
  }
  return from
}

type FaceProps = {
  chartId: string
  box: Box
  rows: ChartRowLike[]
  layout: Layout
  onZoom?: (from: number, to: number) => void
  readout: (row: ChartRowLike) => ReactNode
  behind: ReactNode
  front: ReactNode
  labels: ReactNode
}

function Face({ chartId, box, rows, layout, onZoom, readout, behind, front, labels }: FaceProps) {
  const [hovered, setHovered] = useState<number | null>(null)
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null)
  const pinned = useSyncExternalStore(
    subscribeCrosshair,
    () => Boolean(getCrosshair().pinned),
    () => false,
  )

  const rowUnder = (
    event: { currentTarget: Element },
    at: { clientX: number; clientY: number },
  ) => {
    const face = event.currentTarget.getBoundingClientRect()
    return rowAt(layout, Math.round(at.clientX - face.left), Math.round(at.clientY - face.top))
  }

  const move = (event: MouseEvent<HTMLDivElement>) => {
    const index = rowUnder(event, event)
    setHovered(index)
    if (index === null) return
    const { ts } = rows[index]
    setCrosshair(ts, chartId)
    if (drag) setDrag({ ...drag, to: ts })
  }
  const press = (event: MouseEvent<HTMLDivElement>) => {
    const index = rowUnder(event, event)
    if (index !== null) setDrag({ from: rows[index].ts, to: rows[index].ts })
  }
  const release = () => {
    if (!drag) return
    const [from, to] = drag.from <= drag.to ? [drag.from, drag.to] : [drag.to, drag.from]
    setDrag(null)
    // A click is a drag of zero width. Zooming to an instant would produce an
    // empty chart with no way back, so a selection has to be worth making.
    if (to - from < 1000) pinCrosshair(to)
    else onZoom?.(from, to)
  }
  const leave = () => {
    clearCrosshair()
    setHovered(null)
    setDrag(null)
  }
  const follow = (event: TouchEvent<HTMLDivElement>) => {
    if (event.touches.length) setHovered(rowUnder(event, event.touches[0]))
  }

  const index = hovered !== null && hovered < rows.length ? hovered : null
  const x = index === null ? 0 : layout.xs[index]
  const { left, right, top, bottom } = layout
  return (
    // The frame around this is the control: it takes the keyboard and says so.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the pointer's half of the frame's own keys
    <div
      className="absolute inset-0"
      // A page scrolled under a pointer at rest brings the chart to it.
      onMouseEnter={(event) => setHovered(rowUnder(event, event))}
      onMouseMove={move}
      onMouseDown={press}
      onMouseUp={release}
      onMouseLeave={leave}
      onTouchMove={follow}
    >
      <svg width={box.width} height={box.height} className="block">
        {behind}
        {drag && drag.from !== drag.to && (
          <rect
            data-slot="plot-selection"
            x={instantX(layout, rows, Math.min(drag.from, drag.to))}
            width={
              instantX(layout, rows, Math.max(drag.from, drag.to)) -
              instantX(layout, rows, Math.min(drag.from, drag.to))
            }
            y={top}
            height={bottom - top}
            fill="var(--primary)"
            fillOpacity={0.12}
            stroke="var(--primary)"
            strokeOpacity={0.4}
          />
        )}
        {front}
        {index !== null && (
          <>
            {!pinned && (
              <line
                data-slot="plot-cursor"
                x1={x}
                x2={x}
                y1={top}
                y2={bottom}
                className="stroke-border"
                strokeOpacity={0.28}
              />
            )}
            {layout.curves.map(({ key, color, points }) => {
              const y = points[index].y
              return y !== null && <circle key={key} cx={x} cy={y} r={4} fill={color} />
            })}
          </>
        )}
        {labels}
      </svg>
      {index !== null && !pinned && (
        <Readout x={x} left={left} right={right}>
          {readout(rows[index])}
        </Readout>
      )}
    </div>
  )
}

/**
 * The readout of the row under the pointer, beside the line rather than under
 * the pointer: on a dense page it would cover the neighbouring chart the
 * crosshair exists to let you read. It turns to the line's other side where it
 * would leave the plot, and Escape puts it away until the pointer moves on.
 */
function Readout({
  x,
  left,
  right,
  children,
}: {
  x: number
  left: number
  right: number
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const [dismissed, setDismissed] = useState(false)
  // Put away for the row it was read on: the next one, and the same one come back to, shows it.
  const [readAt, setReadAt] = useState(x)
  if (readAt !== x) {
    setReadAt(x)
    setDismissed(false)
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setDismissed(true)
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [])
  // Placed by its own width, so before it is painted and without drawing twice.
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const { width } = element.getBoundingClientRect()
    const after = x + READOUT_GAP
    const at = after + width > right ? x - width - READOUT_GAP : after
    element.style.transform = `translate(${Math.max(at, left)}px, 0px)`
  })
  if (dismissed) return null
  return (
    <div ref={box} data-slot="plot-readout" className="pointer-events-none absolute top-0 left-0">
      {children}
    </div>
  )
}

/**
 * The line marking the instant another chart is being hovered at.
 *
 * It subscribes on its own, so a pointer sweeping the page re-renders ten
 * one-`div` components instead of ten charts. The position is arithmetic rather
 * than a lookup: the time axis is linear over exactly the rows' window, so an
 * instant's offset is its fraction of the window across the plot.
 */
function SyncedCrosshair({
  chartId,
  rows,
  layout,
}: {
  chartId: string
  rows: ChartRowLike[]
  layout: Layout
}) {
  const { ts, source } = useSyncExternalStore(subscribeCrosshair, getCrosshair, getServerCrosshair)

  if (ts === null || !rows.length) return null
  // The chart the pointer is actually in draws its own line; a second one a
  // pixel away from it reads as a rendering fault.
  if (source === chartId) return null
  if (ts < rows[0].ts || ts > rows[rows.length - 1].ts) return null

  return (
    <div
      aria-hidden
      data-slot="plot-crosshair"
      className="pointer-events-none absolute z-raised w-px bg-foreground/25"
      style={{
        left: instantX(layout, rows, ts),
        top: layout.top,
        height: layout.bottom - layout.top,
      }}
    />
  )
}
