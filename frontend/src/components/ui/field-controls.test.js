import { describe, expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Field } from "../form"
import { Checkbox } from "./checkbox"
import { Input } from "./input"
import { InputGroup, InputGroupInput } from "./input-group"
import { Select } from "./select"
import {
  menuFrameClasses,
  menuItemClasses,
  menuSeparatorClasses,
  menuSurfaceClasses,
  popoverSurfaceClasses,
} from "./menu-styles"
import { Switch } from "./switch"
import { Textarea } from "./textarea"
import { ToggleGroup, ToggleGroupItem } from "./toggle-group"

// Switch, Checkbox and ToggleGroup read the Field they sit in, as Input does.

const tagOf = (html, slot) => html.match(new RegExp(`<[^>]*data-slot="${slot}"[^>]*>`))?.[0] ?? ""
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
const labelFor = (html) => attr(tagOf(html, "label"), "for")
const labelId = (html) => attr(tagOf(html, "label"), "id")

describe("Switch in a Field", () => {
  test("is the field's control: named by its label, described and invalid with its error", () => {
    const html = renderToStaticMarkup(
      h(Field, { label: "Spanning tree", error: "Not on a bond" }, h(Switch)),
    )
    const tag = tagOf(html, "switch")
    expect(attr(tag, "id")).toBe(labelFor(html))
    expect(attr(tag, "aria-describedby")).toBeTruthy()
    expect(attr(tag, "aria-invalid")).toBe("true")
  })

  test("a switch that names itself keeps the hint but not the field's id", () => {
    const html = renderToStaticMarkup(
      h(
        Field,
        { label: "Spanning tree", hint: "Where two switches meet" },
        h(Switch, { "aria-label": "On" }),
      ),
    )
    const tag = tagOf(html, "switch")
    expect(attr(tag, "id")).toBeUndefined()
    expect(attr(tag, "aria-describedby")).toBeTruthy()
  })

  test("outside a Field nothing is added", () => {
    const tag = tagOf(renderToStaticMarkup(h(Switch)), "switch")
    expect(attr(tag, "aria-describedby")).toBeUndefined()
    expect(attr(tag, "aria-invalid")).toBeUndefined()
  })
})

describe("Checkbox in a Field", () => {
  test("is described by the field but never takes its id", () => {
    const html = renderToStaticMarkup(
      h(Field, { label: "Tables", hint: "Only the ticked ones" }, h(Checkbox), h(Checkbox)),
    )
    const boxes = html.match(/<button[^>]*data-slot="checkbox"[^>]*>/g) ?? []
    expect(boxes).toHaveLength(2)
    for (const box of boxes) {
      expect(attr(box, "id")).toBeUndefined()
      expect(attr(box, "aria-describedby")).toBeTruthy()
    }
  })

  test("keeps the id it is given", () => {
    const tag = tagOf(
      renderToStaticMarkup(h(Field, { label: "Ops" }, h(Checkbox, { id: "ops" }))),
      "checkbox",
    )
    expect(attr(tag, "id")).toBe("ops")
  })
})

describe("ToggleGroup in a Field", () => {
  const group = (props) =>
    h(ToggleGroup, { type: "single", ...props }, h(ToggleGroupItem, { value: "a" }, "A"))

  test("is named by the field's label and described by its hint", () => {
    const html = renderToStaticMarkup(h(Field, { label: "Protocol", hint: "TCP or UDP" }, group()))
    const tag = tagOf(html, "toggle-group")
    expect(attr(tag, "aria-labelledby")).toBe(labelId(html))
    expect(attr(tag, "aria-describedby")).toBeTruthy()
  })

  test("a group the caller named keeps its name", () => {
    const html = renderToStaticMarkup(
      h(Field, { label: "Protocol" }, group({ "aria-label": "Mine" })),
    )
    const tag = tagOf(html, "toggle-group")
    expect(attr(tag, "aria-labelledby")).toBeUndefined()
    expect(attr(tag, "aria-label")).toBe("Mine")
  })
})

describe("control surfaces", () => {
  test("a field and a select are one face: a field's fill and an edge that firms on hover", () => {
    const samples = [
      ["input", renderToStaticMarkup(h(Input))],
      ["textarea", renderToStaticMarkup(h(Textarea))],
      ["input-group", renderToStaticMarkup(h(InputGroup, null, h(InputGroupInput)))],
      ["select-trigger", renderToStaticMarkup(h(Select, { value: "a", placeholder: "Pick" }))],
    ]
    for (const [slot, html] of samples) {
      const classes = (attr(tagOf(html, slot), "class") ?? "").split(" ")
      expect(classes).toContain("rounded-lg")
      expect(classes).toContain("bg-field")
      expect(classes).toContain("border-field-edge")
      expect(classes).toContain("hover:border-field-edge-hover")
      expect(classes.filter((name) => /^(shadow|backdrop|glass)-/.test(name))).toEqual([])
    }

    const classesOf = (at) => attr(tagOf(samples[at][1], samples[at][0]), "class") ?? ""
    expect(classesOf(0)).toContain("placeholder:text-faint")
    expect(classesOf(1)).toContain("placeholder:text-faint")
    expect(classesOf(3)).toContain("data-[placeholder]:text-faint")
  })

  test("a checkbox and a switch are the command's blue with a white mark when on", () => {
    const checkbox = attr(tagOf(renderToStaticMarkup(h(Checkbox)), "checkbox"), "class") ?? ""
    expect(checkbox).toContain("rounded-check")
    expect(checkbox).toContain("border-field-edge")
    expect(checkbox).toContain("hover:border-field-edge-hover")
    expect(checkbox).toContain("data-[state=checked]:bg-command")
    expect(checkbox).toContain("data-[state=checked]:text-brand-foreground")

    const swHtml = renderToStaticMarkup(h(Switch))
    const sw = attr(tagOf(swHtml, "switch"), "class") ?? ""
    expect(sw).toContain("data-[state=unchecked]:bg-switch-off")
    expect(sw).toContain("data-[state=checked]:bg-switch-on")
    // 40 by 22 with a 24 by 18 thumb, which leaves 12px for it to cross.
    expect(sw).toContain("data-[size=default]:h-5.5 data-[size=default]:w-10")
    const thumb = attr(tagOf(swHtml, "switch-thumb"), "class") ?? ""
    expect(thumb).toContain("bg-signal-foreground")
    expect(thumb).toContain("group-data-[size=default]/switch:h-4.5")
    expect(thumb).toContain("group-data-[size=default]/switch:w-6")
    expect(thumb).toContain("data-[state=checked]:translate-x-3")
  })

  test("menus share one leaf of glass, concentric rows and hairline separators", () => {
    const menu = menuSurfaceClasses.split(" ")
    expect(menu).toContain("glass-menu")
    expect(menu).toContain("p-1.5")
    expect(menu).toContain("concentric-1.5")
    expect(menu).toContain("origin-(--radix-popper-transform-origin)")
    // The glass brings its own ground, edge, corner and shadow.
    expect(menu.filter((name) => /^(bg|border|rounded|shadow)-/.test(name))).toEqual([])
    expect(popoverSurfaceClasses).toContain(menuSurfaceClasses)
    expect(popoverSurfaceClasses).toContain("max-h-(--radix-popover-content-available-height)")
    expect(popoverSurfaceClasses).toContain("max-w-(--radix-popover-content-available-width)")
    // A phone's page takes the same frame and is opaque.
    expect(menuFrameClasses).not.toContain("glass")
    expect(menuItemClasses).toContain("rounded-concentric")
    expect(menuItemClasses).toContain("data-[highlighted]:glass-hover")
    expect(menuItemClasses).toContain("px-2.5")
    expect(menuSeparatorClasses).toContain("bg-hairline")
  })
})
