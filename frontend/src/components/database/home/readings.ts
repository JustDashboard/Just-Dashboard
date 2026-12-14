import { compactCount } from "@/lib/format"
/** One part of a figure that is a sum. */
export type Part = {
  key: string
  label: string
  /** 0–1 of the whole figure. */
  share: number
  /** The part's own figure, for the pointer. */
  value: string
  color: string
}

/** A rate a second: one decimal while it is small enough to need it. */
export function perSecond(value: number): string {
  if (value <= 0) return "0"
  if (value < 10) return value.toFixed(1).replace(/\.0$/, "")
  return compactCount(value, { exactBelow: 10_000 })
}
