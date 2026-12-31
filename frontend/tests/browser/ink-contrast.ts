import { expect, type Locator } from "@playwright/test"

export type InkReading = {
  text: string
  /** WCAG contrast of the ink on the worst ground under these words. */
  ratio: number
  ink: string
  /** The lightest and the darkest ground, one value where the ground is flat. */
  ground: string[]
}

type Box = { x: number; y: number; width: number; height: number }
type Words = {
  text: string
  /** Red, green and blue from 0 to 255, and alpha from 0 to 1. */
  ink: number[]
  boxes: Box[]
  /** What the styles say is behind the words, or null where only pixels can. */
  ground: number[] | null
}

/**
 * The contrast of every piece of text in an element against what is drawn
 * behind it, as the screen has it.
 *
 * Over an opaque ground the computed styles say it: the fills between that
 * ground and the words are laid on each other. Glass and gradients have no such
 * answer. There the words are hidden, their boxes are photographed, and every
 * pixel of the picture is a ground. Under forced colours the words cannot be
 * hidden, and nothing is see-through either.
 *
 * Words that are off screen, clipped away, or of a control that cannot be used
 * are left out. Let the page come to rest first (`stillFrame`).
 */
export async function inkContrast(target: Locator): Promise<InkReading[]> {
  const words = await target.evaluate(readWords)
  const unknown = words.filter((word) => !word.ground).flatMap((word) => word.boxes)
  if (!unknown.length) return target.evaluate(measure, { words, picture: "", clip: { x: 0, y: 0 } })

  const x = Math.floor(Math.min(...unknown.map((box) => box.x)))
  const y = Math.floor(Math.min(...unknown.map((box) => box.y)))
  const clip = {
    x,
    y,
    width: Math.ceil(Math.max(...unknown.map((box) => box.x + box.width))) - x,
    height: Math.ceil(Math.max(...unknown.map((box) => box.y + box.height))) - y,
  }
  const none =
    "color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important"
  const within = (mark: string) => `[${mark}], [${mark}] *, [${mark}] ::placeholder`
  const style = await target.page().addStyleTag({
    content: `${within("data-ink-hidden")} { ${none} } ${within("data-ink-still")} { transition: none !important }`,
  })
  await target.evaluate((element) => {
    element.setAttribute("data-ink-still", "")
    element.setAttribute("data-ink-hidden", "")
  })
  const picture = (await target.page().screenshot({ clip, scale: "css" })).toString("base64")
  // The words are back before their transitions are: a control fades its ink,
  // and the next reading would find it on its way from nothing.
  await target.evaluate((element) => {
    element.removeAttribute("data-ink-hidden")
    element.getBoundingClientRect()
    element.removeAttribute("data-ink-still")
  })
  await style.evaluate((element) => (element as Element).remove())
  return target.evaluate(measure, { words, picture, clip })
}

/** Every word in the element is at least `least` to 1 on the worst of its ground. */
export async function expectReadable(target: Locator, where: string, least = 4.5) {
  const read = await inkContrast(target)
  expect(read.length, `no text to measure: ${where}`).toBeGreaterThan(0)
  expect(
    read.filter((words) => words.ratio < least),
    `text under ${least}:1: ${where}`,
  ).toEqual([])
}

/** Runs in the page: the words on screen, their ink, and their ground where styles say it. */
function readWords(target: Element): Words[] {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 1
  const pen = canvas.getContext("2d", { willReadFrequently: true })!
  const paint = (colour: string) => {
    pen.fillStyle = "transparent"
    pen.fillStyle = colour
    pen.fillRect(0, 0, 1, 1)
    const [red, green, blue, alpha] = pen.getImageData(0, 0, 1, 1).data
    return [red, green, blue, alpha / 255]
  }
  const alone = (colour: string) => {
    pen.clearRect(0, 0, 1, 1)
    return paint(colour)
  }
  const clear = (style: CSSStyleDeclaration) =>
    alone(style.backgroundColor)[3] === 0 && style.backgroundImage === "none"

  /** The part of a box that no ancestor and no window edge cuts off. */
  const visible = (rect: DOMRect, from: Element): Box | null => {
    let [left, top] = [Math.max(rect.left, 0), Math.max(rect.top, 0)]
    let [right, bottom] = [Math.min(rect.right, innerWidth), Math.min(rect.bottom, innerHeight)]
    for (let node: Element | null = from; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.overflow !== "visible" && style.display !== "inline") {
        const edge = node.getBoundingClientRect()
        ;[left, top] = [Math.max(left, edge.left), Math.max(top, edge.top)]
        ;[right, bottom] = [Math.min(right, edge.right), Math.min(bottom, edge.bottom)]
      }
      if (style.position === "fixed") break
    }
    const [width, height] = [right - left, bottom - top]
    return width > 1 && height > 1 ? { x: left, y: top, width, height } : null
  }

  /**
   * The fills under the words, topmost first, down to the first opaque one. The
   * list comes from the point and not from the parents, because a chosen face
   * that slides is an element beside its label, not around it.
   */
  const groundUnder = (element: Element, box: Box) => {
    const all = document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    const start = all.indexOf(element)
    const fills: string[] = []
    for (const node of start < 0 ? [] : all.slice(start)) {
      for (const part of ["::after", "::before", undefined]) {
        const style = getComputedStyle(node, part)
        if (part && (style.content === "none" || style.position !== "absolute")) continue
        // A hairline or a mark drawn beside the words is not their ground.
        if (part && parseFloat(style.height) < box.height) continue
        if (style.backdropFilter !== "none") return null
        if (clear(style)) continue
        if (style.backgroundImage !== "none" || Number(style.opacity) < 1) return null
        fills.push(style.backgroundColor)
        if (alone(style.backgroundColor)[3] === 1) {
          pen.clearRect(0, 0, 1, 1)
          return fills.reverse().map(paint).at(-1)!
        }
      }
    }
    return null
  }

  const found: { text: string; element: Element; colour: string; rects: DOMRect[] }[] = []
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent!.trim()
    if (!text) continue
    const range = document.createRange()
    range.selectNodeContents(walker.currentNode)
    const element = walker.currentNode.parentElement!
    const colour = getComputedStyle(element).color
    found.push({ text, element, colour, rects: [...range.getClientRects()] })
  }
  const typed = "input:not([type=checkbox], [type=radio], [type=range], [type=file]), textarea"
  for (const field of target.querySelectorAll<HTMLInputElement>(typed)) {
    const text = field.value || field.placeholder
    const colour = getComputedStyle(field, field.value ? undefined : "::placeholder").color
    if (text) found.push({ text, element: field, colour, rects: [field.getBoundingClientRect()] })
  }

  // A face under its label ignores the pointer, and so would the question of
  // what is at a point. No frame is drawn before this is taken away again.
  const reach = document.createElement("style")
  reach.textContent = "* { pointer-events: auto !important }"
  document.head.append(reach)
  const words = found.flatMap(({ text, element, colour, rects }) => {
    if (element.closest(":disabled, [aria-disabled=true], [data-disabled]")) return []
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return []
    const boxes = rects.map((rect) => visible(rect, element)).filter((box) => box !== null)
    if (!boxes.length) return []
    const ink = alone(colour)
    for (let node: Element | null = element; node; node = node.parentElement)
      ink[3] *= Number(getComputedStyle(node).opacity)
    return [{ text: text.slice(0, 80), ink, boxes, ground: groundUnder(element, boxes[0]) }]
  })
  reach.remove()
  return words
}

/** Runs in the page: each ink laid on every ground it has, and the worst ratio. */
async function measure(
  _: Element,
  { words, picture, clip }: { words: Words[]; picture: string; clip: { x: number; y: number } },
): Promise<InkReading[]> {
  let pixels: ImageData | null = null
  if (picture) {
    const bytes = Uint8Array.from(atob(picture), (letter) => letter.charCodeAt(0))
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }))
    const canvas = document.createElement("canvas")
    canvas.width = image.width
    canvas.height = image.height
    const pen = canvas.getContext("2d", { willReadFrequently: true })!
    pen.drawImage(image, 0, 0)
    pixels = pen.getImageData(0, 0, image.width, image.height)
  }
  const luminance = (colour: number[]) => {
    const [red, green, blue] = colour.map((value) => {
      const part = value / 255
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const hex = (colour: number[]) =>
    `#${colour
      .slice(0, 3)
      .map((value) => Math.round(value).toString(16).padStart(2, "0"))
      .join("")}`
  return words.map(({ text, ink, boxes, ground }) => {
    const grounds: number[][] = ground ? [ground] : []
    if (!ground && pixels) {
      for (const box of boxes) {
        const right = Math.min(Math.floor(box.x + box.width - clip.x), pixels.width)
        const bottom = Math.min(Math.floor(box.y + box.height - clip.y), pixels.height)
        for (let y = Math.ceil(box.y - clip.y); y < bottom; y++) {
          for (let x = Math.ceil(box.x - clip.x); x < right; x++) {
            const at = (y * pixels.width + x) * 4
            grounds.push([...pixels.data.slice(at, at + 3)])
          }
        }
      }
    }
    const read = grounds
      .map((under) => {
        const drawn = under.map((value, part) => value + (ink[part] - value) * ink[3])
        const [light, dark] = [luminance(under), luminance(drawn)].sort((a, b) => b - a)
        return { under, light: luminance(under), ratio: (light + 0.05) / (dark + 0.05) }
      })
      .sort((a, b) => b.light - a.light)
    return {
      text,
      // Rounded down: 4.496 is not 4.5.
      ratio: Math.floor(Math.min(...read.map((one) => one.ratio)) * 100) / 100,
      ink: hex(ink),
      ground: [...new Set([read[0], read.at(-1)!].map((one) => hex(one.under)))],
    }
  })
}
