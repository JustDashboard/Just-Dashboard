import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { cn } from "./utils"

const css = readFileSync(join(import.meta.dir, "..", "app", "globals.css"), "utf8")

/** Every name a theme namespace adds, read from globals.css rather than listed twice. */
function themeNames(namespace) {
  const re = new RegExp(`--${namespace}-([a-z0-9-]+?):`, "g")
  return [...new Set([...css.matchAll(re)].map((m) => m[1]))].filter((name) => !name.includes("--"))
}

describe("cn knows the theme's own names", () => {
  test("a type step is a size, so a colour beside it does not drop it", () => {
    expect(cn("text-hint text-muted-foreground")).toBe("text-hint text-muted-foreground")
    expect(cn("text-xs", "text-hint")).toBe("text-hint")
    expect(cn("text-micro", "text-title")).toBe("text-title")
  })

  test("a touch step beside the body size is a second size, not a conflict", () => {
    expect(cn("text-body pointer-coarse:text-base")).toBe("text-body pointer-coarse:text-base")
    expect(cn("text-body max-sm:text-base", "text-xs")).toBe("max-sm:text-base text-xs")
  })

  test("each named layer overrides a raw one and the layer before it", () => {
    const layers = themeNames("z-index")
    expect(layers).toEqual(["raised", "sticky", "pane", "float", "immersive", "overlay", "tooltip"])
    for (const layer of layers) expect(cn("z-10", `z-${layer}`)).toBe(`z-${layer}`)
    expect(cn("z-overlay", "z-tooltip")).toBe("z-tooltip")
  })

  test("a machine's name and code are two faces, and one material is one choice", () => {
    expect(cn("font-mono", "font-id")).toBe("font-id")
    expect(cn("font-id", "font-mono")).toBe("font-mono")
    expect(cn("font-id font-medium")).toBe("font-id font-medium")
    expect(cn("glass-menu", "glass-sheet")).toBe("glass-sheet")
    expect(cn("rounded-xl", "rounded-group")).toBe("rounded-group")
    expect(cn("rounded-group", "rounded-none")).toBe("rounded-none")
    expect(cn("rounded-lg", "rounded-concentric")).toBe("rounded-concentric")
  })

  test("the swatch and tile radii are radii", () => {
    expect(cn("rounded-md", "rounded-xs")).toBe("rounded-xs")
    for (const name of themeNames("radius").filter((n) => n.startsWith("tile-"))) {
      expect(cn("rounded-lg", `rounded-${name}`)).toBe(`rounded-${name}`)
      expect(cn(`rounded-${name}`, "rounded-xl")).toBe("rounded-xl")
    }
    expect(themeNames("radius")).toContain("tile-md")
  })

  test("motion lengths and curves are durations and easings", () => {
    const lengths = themeNames("transition-duration")
    expect(lengths).toEqual(["fast", "base", "slow", "fill"])
    for (const name of lengths)
      expect(cn("duration-200", `duration-${name}`)).toBe(`duration-${name}`)
    expect(cn("ease-out", "ease-arrive")).toBe("ease-arrive")
    expect(cn("ease-arrive", "ease-standard")).toBe("ease-standard")
    expect(cn("transition-colors", "transition-fill")).toBe("transition-fill")
  })

  test("tracking, layout values, control heights and the safe area", () => {
    expect(cn("tracking-wide", "tracking-code")).toBe("tracking-code")
    expect(cn("grid-cols-2", "grid-cols-main-end")).toBe("grid-cols-main-end")
    expect(cn("grid-cols-start-main", "grid-cols-start-main-end")).toBe("grid-cols-start-main-end")
    expect(cn("grid-rows-2", "grid-rows-fill")).toBe("grid-rows-fill")
    expect(cn("w-72", "w-rail")).toBe("w-rail")
    expect(cn("w-rail", "w-inspector")).toBe("w-inspector")
    expect(cn("h-[min(75vh,40rem)]", "h-workbench")).toBe("h-workbench")
    expect(cn("max-h-96", "max-h-rail")).toBe("max-h-rail")
    expect(cn("h-9", "h-control-regular")).toBe("h-control-regular")
    expect(cn("size-8", "size-control-compact")).toBe("size-control-compact")
    expect(cn("pb-2", "pb-safe")).toBe("pb-safe")
    expect(cn("shadow-rim", "shadow-none")).toBe("shadow-none")
    expect(cn("shadow-md", "shadow-float")).toBe("shadow-float")
  })
})

/*
 * The inks against the grounds they are set on, computed from the tokens in
 * globals.css: a new ink or a retuned ground is checked against every one of
 * them here, before any page draws it.
 */
const root = css.slice(css.indexOf(":root {"), css.indexOf("\n}", css.indexOf(":root {")))
const read = (block) =>
  Object.fromEntries(
    [...block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  )
const tokens = read(root)
/** A phone's own ground, group and field over the desk's. */
const phoneAt = css.indexOf(
  "@media (width < 40rem), (pointer: coarse) and (height < 30rem) {\n  :root",
)
const phone = { ...tokens, ...read(css.slice(phoneAt, css.indexOf("\n  }", phoneAt))) }

/** A function's arguments, split at the commas that are not inside a bracket of their own. */
function args(list) {
  const out = []
  let depth = 0
  let from = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++
    else if (list[i] === ")") depth--
    else if (list[i] === "," && depth === 0) {
      out.push(list.slice(from, i).trim())
      from = i + 1
    }
  }
  return [...out, list.slice(from).trim()]
}

/**
 * A colour as OKLab, from an `oklch()`, a `#hex`, a `var()` (with its fallback) or a
 * `color-mix(in oklab …)`, nested or not. A translucent `oklch(… / a)`, as the lines are, is read
 * as it lands on the page's ground. `scope` is the custom properties in force where it is drawn:
 * the root's, or those with what an element sets on itself, as a map frame sets its colour.
 */
function oklab(value, scope = tokens) {
  value = value.trim().replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")")
  const ref = value.match(/^var\(--([a-z0-9-]+)(?:, (.+))?\)$/)
  if (ref) {
    if (scope[ref[1]] !== undefined) return oklab(scope[ref[1]], scope)
    if (ref[2] !== undefined) return oklab(ref[2], scope)
    throw new Error(`--${ref[1]} is not set`)
  }
  const alpha = value.match(/^oklch\(([0-9.]+ [0-9.]+ [0-9.]+) \/ ([0-9.]+)\)$/)
  if (alpha) {
    const a = Number(alpha[2])
    const ink = oklab(`oklch(${alpha[1]})`)
    const ground = oklab("var(--background)", scope)
    return ink.map((x, i) => x * a + ground[i] * (1 - a))
  }
  const lch = value.match(/^oklch\(([0-9.]+) ([0-9.]+) ([0-9.]+)\)$/)
  if (lch) {
    const [L, C, h] = lch.slice(1).map(Number)
    const rad = (h * Math.PI) / 180
    return [L, C * Math.cos(rad), C * Math.sin(rad)]
  }
  if (value === "#000") return [0, 0, 0]
  const mix = value.match(/^color-mix\(in oklab, (.+)\)$/)
  if (mix) {
    const [a, b] = args(mix[1]).map((part) => {
      const [, colour, share] = part.match(/^(.+?)(?: ([0-9.]+)%)?$/)
      return { colour, share: share === undefined ? undefined : Number(share) / 100 }
    })
    if (b.colour !== "transparent") {
      const p = a.share ?? (b.share === undefined ? 0.5 : 1 - b.share)
      const [x, y] = [oklab(a.colour, scope), oklab(b.colour, scope)]
      return x.map((v, i) => v * p + y[i] * (1 - p))
    }
  }
  throw new Error(`cannot read the colour ${value}`)
}

/** An OKLab colour's linear sRGB channels, held to what a screen can draw. */
function channels([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => Math.min(1, Math.max(0, c)))
}

const encode = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

function luminance(colour) {
  const rgb = channels(colour)
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
}

/** WCAG contrast between two colours, a token's name or a ground's value in its scope. */
function contrast(ink, ground, scope = tokens) {
  const colour = (c) =>
    typeof c === "string" ? oklab(`var(--${c})`, scope) : oklab(c.value, c.scope)
  const [x, y] = [luminance(colour(ink)), luminance(colour(ground))]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/*
 * The map's frames are grounds too, set on the frame rather than the root: a
 * system's head carries its name, its kind and its state (a failing one in the
 * red), the frame's ground the names of its ports, and a stack's frame inside it
 * its own head. Each in every colour a frame can be given, and in none; read from
 * the stylesheet, so a retuned wash or a new colour is checked here.
 */
const MAP_TINTS = [...css.matchAll(/\[data-map-tint="([a-z]+)"\] \{\s*--map-tint: ([^;]+);/g)]
const declared = (pattern) => [...css.matchAll(pattern)].map((m) => m[1])
const MAP_GROUNDS = [
  ...declared(/--map-head:\s*([^;]+);/g).map((value) => ["a frame's head", value]),
  ...declared(/--map-ground:\s*([^;]+);/g).map((value) => ["a frame's ground", value]),
  ...declared(/\.map-stack \{\s*background:\s*([^;]+);/g).map((value) => [
    "a stack's frame",
    value,
  ]),
].flatMap(([what, value]) =>
  [["no colour"], ...MAP_TINTS.map(([, name, tint]) => [name, tint])]
    // A rule that reads the colour without a fallback is one set where a colour is.
    .filter(([, tint]) => tint || !/var\(--map-tint\)/.test(value))
    .map(([name, tint]) => ({
      name: `${what} in ${name}`,
      value,
      scope: {
        ...tokens,
        ...(tint && { "map-tint": tint }),
        "map-ground": declared(/--map-ground:\s*([^;]+);/g)[0],
      },
    })),
)

describe("contrast, from the tokens", () => {
  // The selection ground and the control face are in the list: a selected rail
  // row or ChoiceCard is where the faint ink and the red of a failure fell to
  // 4.0 and 3.9 (A11Y-01), so keep both in the check alongside fields and panels.
  const grounds = ["background", "card", "field", "popover", "muted", "accent", "control"]

  test("the faint ink, the red and the muted ink keep 4.5:1 on every text ground", () => {
    const low = []
    for (const ink of ["faint", "destructive", "muted-foreground"]) {
      for (const ground of [...grounds, ...MAP_GROUNDS]) {
        const ratio = contrast(ink, ground)
        if (ratio < 4.5) low.push(`${ink} on ${ground.name ?? ground}: ${ratio.toFixed(2)}`)
      }
    }
    expect(low).toEqual([])
    // A frame's head, its ground and a stack's, each in the eight colours and in none.
    expect(new Set(MAP_GROUNDS.map((g) => g.name)).size).toBe(27)
    expect(contrast("faint", "accent")).toBeGreaterThanOrEqual(4.5)
    expect(contrast("destructive", "accent")).toBeGreaterThanOrEqual(4.5)
    expect(contrast("faint", "background")).toBeGreaterThanOrEqual(4.5)
    expect(contrast("destructive", "background")).toBeGreaterThanOrEqual(4.5)
  })

  test("a danger button's red words keep 4.5:1 on its grey, wherever the button stands", () => {
    // A wash of white mixes in sRGB, as the browser lays it, not in OKLab.
    const on = (ground, wash, scope) => {
      const alpha = Number(scope[wash].match(/\/ ([0-9.]+)\)$/)[1])
      const lit = channels(oklab(`var(--${ground})`, scope))
        .map((c) => encode(c) * (1 - alpha) + alpha)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      return 0.2126 * lit[0] + 0.7152 * lit[1] + 0.0722 * lit[2]
    }
    const words = luminance(oklab("var(--destructive-on-fill)"))
    const ratio = (...where) => (words + 0.05) / (on(...where) + 0.05)
    for (const ground of ["background", "card", "popover"])
      for (const scope of [tokens, phone])
        expect(ratio(ground, "fill", scope)).toBeGreaterThanOrEqual(4.5)
    // A pointer is a desk's, over a group or the window.
    for (const ground of ["background", "card"])
      expect(ratio(ground, "fill-hover", tokens)).toBeGreaterThanOrEqual(4.5)
  })

  test("a phone's ground, group and field carry the same inks", () => {
    expect(phone.ground).not.toBe(tokens.ground)
    const low = []
    for (const ink of ["faint", "destructive", "muted-foreground", "brand", "success", "warning"]) {
      for (const ground of ["background", "card", "field", "popover"]) {
        const ratio = contrast(ink, ground, phone)
        if (ratio < 4.5) low.push(`${ink} on ${ground}: ${ratio.toFixed(2)}`)
      }
    }
    expect(low).toEqual([])
  })

  // At rest a field is told by its fill, its label above it and a soft edge, as
  // the system's own is. The edge that has to be seen is the one in use.
  test("a field in use has an edge that stands out from it and its surroundings", () => {
    for (const scope of [tokens, phone]) {
      for (const ground of grounds) {
        expect(contrast("field-edge-hover", ground, scope)).toBeGreaterThanOrEqual(3)
      }
    }
    expect(contrast("field-edge", "background")).toBeGreaterThan(1.3)
  })

  // Every blue has one job, and each is measured for it (foundations/colour.md).
  test("the command's face carries a white label at rest, under the pointer and pressed", () => {
    for (const face of ["command", "command-hover", "command-active"]) {
      expect(contrast("brand-foreground", face)).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast("destructive-foreground", "destructive-face")).toBeGreaterThanOrEqual(4.5)
    expect(contrast("destructive-foreground", "destructive-active")).toBeGreaterThanOrEqual(4.5)
    expect(contrast("destructive-foreground", "selection")).toBeGreaterThanOrEqual(7)
  })

  test("the ring, and a switch on or off, stand out from what they are drawn on", () => {
    for (const scope of [tokens, phone]) {
      for (const mark of ["ring", "switch-on"]) {
        for (const ground of ["background", "card", "field", "popover"]) {
          expect(contrast(mark, ground, scope)).toBeGreaterThanOrEqual(3)
        }
      }
      for (const ground of ["background", "card"]) {
        expect(contrast("switch-off", ground, scope)).toBeGreaterThanOrEqual(3)
      }
    }
  })

  test("the selection ground is still a step off the card it selects on", () => {
    expect(contrast("accent", "card")).toBeGreaterThan(1.05)
  })

  test("higher contrast keeps control edges visible at rest and on hover", () => {
    const rule = css.match(/@media \(prefers-contrast: more\)\s*{([^}]+)/)?.[1] ?? ""
    expect(rule).toContain(".bg-field")
    expect(rule).toContain(".bg-control")
    expect(rule).toContain('[data-slot="switch"]')
    for (const edge of ["border", "border-strong", "field-edge", "field-edge-hover"]) {
      const ink = rule.match(new RegExp(`--${edge}: var\\(--([a-z-]+)\\)`))?.[1]
      expect(ink).toBeDefined()
      for (const ground of ["background", "card", "popover", "control", "control-hover"]) {
        expect(contrast(ink, ground)).toBeGreaterThanOrEqual(3)
      }
    }
  })

  test("higher contrast lifts the quiet inks to 7:1", () => {
    const rule = css.match(/--border-strong: var\(--muted-foreground\);\s*}\s*:root {([^}]+)}/)?.[1]
    for (const ink of ["muted-foreground", "faint"]) {
      const value = rule?.match(new RegExp(`--${ink}: (oklch\\([^)]+\\));`))?.[1]
      const scope = { ...tokens, [ink]: value }
      for (const ground of ["background", "card", "popover"])
        expect(contrast(ink, ground, scope)).toBeGreaterThanOrEqual(7)
    }
  })

  // The window, a group on it, and what floats over both: each a step up, so a
  // surface is told by its ground and needs no edge.
  test("each surface is a step up from the one it stands on", () => {
    const L = (name, scope) => oklab(`var(--${name})`, scope)[0]
    expect(L("background")).toBe(L("ground"))
    expect(L("surface-sunken")).toBeLessThan(L("card"))
    expect(L("card")).toBeGreaterThan(L("background") + 0.05)
    expect(L("field")).toBeGreaterThan(L("card") + 0.03)
    expect(L("popover")).toBeGreaterThan(L("card"))
    expect(L("control")).toBeGreaterThan(L("popover"))
    expect(L("control-hover")).toBeGreaterThan(L("control"))
    expect(L("control-active")).toBeLessThan(L("control"))
    expect(L("border-strong")).toBeGreaterThan(L("border"))
    expect(L("border")).toBeGreaterThan(L("line-subtle"))
    expect(L("background", phone)).toBe(0)
    expect(L("field", phone)).toBeGreaterThan(L("card", phone) + 0.03)
  })

  // The received half of every in/out pair: off the success hue, and a
  // graphic that still holds 3:1 on the page and on a card.
  test("--chart-5 is a teal apart from success, and reads on the page", () => {
    const hue = (name) => Number(tokens[name].match(/oklch\([0-9.]+ [0-9.]+ ([0-9.]+)\)/)[1])
    expect(Math.abs(hue("chart-5") - hue("success"))).toBeGreaterThan(25)
    expect(hue("chart-5")).toBeGreaterThanOrEqual(190)
    expect(hue("chart-5")).toBeLessThanOrEqual(210)
    expect(contrast("chart-5", "background")).toBeGreaterThanOrEqual(3)
    expect(contrast("chart-5", "card")).toBeGreaterThanOrEqual(3)
  })
})
