/**
 * How wide an axis label comes out, asked of a canvas. The page can answer the
 * same question, by laying itself out once per label: eleven charts with a day
 * on their axis measured some seventy each.
 */

/** The size of every label on an axis, and the height the page gives a line of it. */
export const LABEL_SIZE = 11
export const LABEL_HEIGHT = 16.5

/** Measures one label. The same one for the same type, so a memo can hold on to it. */
export type Ruler = {
  /** The room it takes in a line. */
  width: (label: string) => number
  /** The box around what is drawn, which a last letter set tight can stand out of. */
  drawn: (label: string) => number
}

type Sizes = { width: number; drawn: number }

const rulers = new Map<string, Ruler>()
let pen: CanvasRenderingContext2D | null = null

/** What measures labels drawn inside `host`, in its own face and spacing. */
export function rulerIn(host: Element): Ruler {
  const { fontFamily, letterSpacing } = getComputedStyle(host)
  const type = `${fontFamily}|${letterSpacing}`
  let ruler = rulers.get(type)
  if (!ruler) {
    const known = new Map<string, Sizes>()
    const sizes = (label: string): Sizes => {
      const before = known.get(label)
      if (before) return before
      pen ??= document.createElement("canvas").getContext("2d")
      if (!pen) return { width: label.length * 6.6, drawn: label.length * 6.6 }
      pen.font = `400 ${LABEL_SIZE}px ${fontFamily}`
      pen.letterSpacing = letterSpacing === "normal" ? "0px" : letterSpacing
      pen.textRendering = "geometricPrecision"
      const print = pen.measureText(label)
      // The page lays text out in sixty-fourths of a pixel.
      const width = Math.ceil(print.width * 64) / 64
      const drawn =
        Math.max(width, print.actualBoundingBoxRight) + Math.max(0, print.actualBoundingBoxLeft)
      // A chart left open names a new second every second.
      if (known.size > 4000) known.clear()
      // Before the face has arrived these are some other face's sizes.
      if (document.fonts.status === "loaded") known.set(label, { width, drawn })
      return { width, drawn }
    }
    ruler = { width: (label) => sizes(label).width, drawn: (label) => sizes(label).drawn }
    rulers.set(type, ruler)
  }
  return ruler
}
