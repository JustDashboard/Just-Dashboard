import { bytes, compactCount } from "@/lib/format"
import { CHART_UNITS, type ChartUnit, type ChartView } from "@/components/database/home/charts"
import { perSecond } from "@/components/database/home/readings"
import { chartRows, gauge, type Sample } from "@/components/database/home/samples"

/** The newest reading and one line of context. Performance has the plots. */
export type LineReading = {
  /** The first measurement's newest reading in words; `undefined` before there is one. */
  words: string | undefined
  /** Other measurements take priority over a range summary on the same line. */
  rest: string | undefined
}

/** A reading in words: the figure in its unit, then what it counts. */
export function said(unit: ChartUnit, value: number, label: string, whole = true): string {
  const what = label.toLowerCase()
  switch (unit) {
    case "count":
      return `${compactCount(value, { exactBelow: 10_000 })} ${what}`
    case "rate":
      return `${perSecond(value)} ${what}${whole ? " a second" : ""}`
    case "bytes":
      return `${bytes(value)} ${what}`
    case "bytesRate":
      return `${bytes(value)} ${what}${whole ? " a second" : ""}`
    case "percent":
      return `${value.toFixed(1)}% ${what}`
  }
}

/** Recorded values in order, skipping gaps. */
function run(rows: readonly Record<string, number>[], key: string) {
  const values: number[] = []
  for (const row of rows) {
    const value = row[key]
    if (typeof value === "number") values.push(value)
  }
  return values
}

export function lineReading(view: ChartView, samples: readonly Sample[]): LineReading {
  const rows = chartRows(samples, view.sources)
  const [first, ...others] = view.series
  const values = first ? run(rows, first.key) : []
  const newest = values.at(-1)
  const ceiling = view.ceiling ? gauge(samples, view.ceiling) : undefined
  const words =
    first && newest !== undefined
      ? `${said(view.unit, newest, first.label)}${ceiling && ceiling > 0 ? ` of ${compactCount(ceiling, { exactBelow: 10_000 })}` : ""}`
      : undefined
  const rest = others
    .flatMap((line) => {
      const value = run(rows, line.key).at(-1)
      return value === undefined ? [] : [said(view.unit, value, line.label, false)]
    })
    .join(" · ")
  if (rest || newest === undefined || values.length < 2) return { words, rest: rest || undefined }

  // A dip in cache hits matters more than a peak. Skip a repeat of the current figure.
  const dip = view.unit === "percent"
  const extreme = values.reduce((a, b) => (dip ? Math.min(a, b) : Math.max(a, b)))
  const format = CHART_UNITS[view.unit].format ?? ((value: number) => `${value.toFixed(1)}%`)
  const reading = format(extreme)
  const hint = `${dip ? "low" : "peak"} ${reading}`
  return { words, rest: reading === format(newest) ? undefined : hint }
}
