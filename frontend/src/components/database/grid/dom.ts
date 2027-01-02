import { clampWidth, columnHeaderWidth, fitWidth, type OrderedColumn } from "./layout"
import { valueAt, type GridModel } from "./model"
import { sortState } from "./sort"
import type { GridSort } from "./types"
import { formatCell } from "./values"

/**
 * The grid's dealings with the document: which cell an event landed on, a drag
 * that outlives the element it began on, and how wide a column's text is.
 */

export interface Hit {
  row: number
  /** -1 for the gutter. */
  col: number
  gutter: boolean
}

/** Which cell an event landed on, read off the attributes the rows carry. */
export function hitTest(target: EventTarget | null): Hit | null {
  if (!(target instanceof Element)) return null
  const rowElement = target.closest("[data-row]")
  if (!rowElement) return null
  const row = Number(rowElement.getAttribute("data-row"))
  const cell = target.closest("[data-col]")
  if (cell) return { row, col: Number(cell.getAttribute("data-col")), gutter: false }
  return target.closest("[data-gutter]") ? { row, col: -1, gutter: true } : null
}

/**
 * Follows the pointer until it is released, wherever that happens.
 *
 * Listeners on the window rather than pointer capture: a captured pointer
 * retargets the click and the double-click that follow to the capturing
 * element, and the grid reads which cell was double-clicked from the event's
 * target. The price is a release outside the window going unheard, so a move
 * that arrives with no button down ends the drag itself.
 *
 * Returns the function that ends it early — for an unmount in mid-drag.
 */
export function trackPointer(onMove: (event: PointerEvent) => void, onEnd: () => void): () => void {
  const move = (event: PointerEvent) => {
    if (event.buttons === 0) end()
    else onMove(event)
  }
  const end = () => {
    window.removeEventListener("pointermove", move)
    window.removeEventListener("pointerup", end)
    window.removeEventListener("pointercancel", end)
    onEnd()
  }
  window.addEventListener("pointermove", move)
  window.addEventListener("pointerup", end)
  window.addEventListener("pointercancel", end)
  return end
}

const TEXT_RENDERING: readonly CanvasTextRendering[] = [
  "geometricPrecision",
  "optimizeLegibility",
  "optimizeSpeed",
]

/**
 * Measures text as `selector` draws it. The font alone is not enough: the page
 * asks for exact advances and a size's own letter spacing, a canvas by default
 * for neither, and a fraction of a pixel too little cuts the last word.
 */
function textMeasure(
  canvas: CanvasRenderingContext2D,
  root: Element,
  selector: string,
  fallback: string,
): (text: string) => number {
  const element = root.querySelector(selector)
  if (element) {
    // The `font` shorthand reads back empty in some browsers; its parts do not.
    const style = getComputedStyle(element)
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    canvas.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing
    // Chromium reads the value back in small letters, which a canvas passes over.
    const rendering = style.textRendering.toLowerCase()
    canvas.textRendering =
      TEXT_RENDERING.find((value) => value.toLowerCase() === rendering) ?? "auto"
  } else {
    canvas.font = fallback
  }
  return (text) => canvas.measureText(text).width
}

/** Measure both faces once for the whole layout, including columns outside the window. */
export function measureHeaders(
  root: Element,
  columns: readonly OrderedColumn[],
  touch: boolean,
  scale: number,
  sort: GridSort,
): number[] {
  const canvas = document.createElement("canvas").getContext("2d")
  if (!canvas) return []
  const nameWidth = textMeasure(canvas, root, "[data-hcol]", `500 ${13 * scale}px sans-serif`)
  const names = columns.map(({ column }) => nameWidth(column.name))
  const typeWidth = textMeasure(
    canvas,
    root,
    "[data-hcol] [data-slot=tag]",
    `500 ${12 * scale}px sans-serif`,
  )
  return columns.map(({ column }, index) => {
    const type = typeWidth(column.typeName?.slice(0, 18) ?? "")
    const key = sortState(sort, column.key)
    const rank = key?.order ? typeWidth(String(key.order)) : 0
    const indicator = key ? 14 * (touch ? 1 : scale) + rank : 0
    return columnHeaderWidth(column, touch, names[index], scale, type, indicator)
  })
}

/**
 * The width that fits a column to what it shows.
 *
 * Measured on a canvas in the cells' own font, over the rows on screen and a
 * little past them: fitting to rows nobody has scrolled to would cost a pass
 * over the whole page for a width they may never see.
 */
export function measureColumn(
  root: Element,
  model: GridModel,
  entry: OrderedColumn,
  firstRow: number,
  touch: boolean,
): number | null {
  const canvas = document.createElement("canvas").getContext("2d")
  if (!canvas) return null
  const { column } = entry
  const scale = Math.max(1, parseFloat(getComputedStyle(document.documentElement).fontSize) / 16)
  const [header] = measureHeaders(root, [entry], touch, scale, [])
  const width = textMeasure(canvas, root, "[data-col]", "13px sans-serif")
  const texts: string[] = []
  const end = Math.min(firstRow + 200, model.ids.length)
  for (let row = firstRow; row < end; row++) {
    const shown = formatCell(valueAt(model, row, entry), column)
    texts.push(shown.lead ? `${shown.lead}  ${shown.text}` : shown.text)
  }
  const fitted = fitWidth(texts, width, {
    padding: column.foreignKey ? 40 : 20,
    header,
  })
  return clampWidth(fitted, touch)
}
