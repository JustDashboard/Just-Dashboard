"use client"

import { ChartActivity, Warning, type Icon } from "@/components/icons"
import { readingLook, readingShown, type ReadingsWindow } from "@/components/logs/logs-model"
import type { LensReadingTile } from "@/components/logs/lens-readings"
import { NoReading, ReadingLine, ReadingMark } from "@/components/reading-line"
import { NumberTicker } from "@/components/ui/number-ticker"

/** A reading's glyph and its own hue (§10). */
export type ReadingLook = { icon: Icon; hue: string }

/**
 * One of a log lens's readings as a `ReadingLine`: its glyph on its hue, its
 * name, and the count over the lens's window as words.
 *
 * Container and stack logs once showed these counts as tiles. A caller
 * can supply a glyph and series colour with `look`. Otherwise a positive
 * count can take the warning or danger tone supplied by the lens.
 */
export function LensReadingLine({
  tile,
  window,
  look,
  pressed,
  onPick,
}: {
  tile: LensReadingTile
  window: ReadingsWindow
  look?: ReadingLook
  /** The log is narrowed to this reading's lines now. */
  pressed?: boolean
  onPick?: () => void
}) {
  const { reading, figure } = tile
  const { value, decimals } = readingShown(reading, figure, window)
  const drawn = readingLook(reading, figure ? value : 0)
  const lit = drawn.tone
  const hue = look?.hue ?? drawn.hue
  const Glyph = look?.icon ?? (lit === "danger" || lit === "warning" ? Warning : ChartActivity)
  const hint =
    figure && value === 0 && reading.requires
      ? `Logged only with ${reading.requires} set`
      : reading.hint
  const name = reading.label.toLowerCase()
  const toggle = onPick
    ? {
        onPress: onPick,
        pressed: pressed ?? false,
        label: pressed
          ? `Show every line again, not only the ${name}`
          : `Show the lines behind ${name}`,
      }
    : {}
  return (
    <ReadingLine
      {...toggle}
      mark={<ReadingMark glyph={Glyph} hue={hue} tone={look ? undefined : lit} />}
      name={reading.label}
      hint={hint}
    >
      {figure ? (
        <span className="numeric">
          <NumberTicker value={value} decimalPlaces={decimals} />
          {figure.capped && "+"}{" "}
          {reading.figure === "per_minute" ? "a minute" : `in ${window.long}`}
        </span>
      ) : (
        <NoReading>No reading yet</NoReading>
      )}
    </ReadingLine>
  )
}
