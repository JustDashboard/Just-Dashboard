import { describe, expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Field } from "../form"
import { Checkbox } from "./checkbox"
import { Input } from "./input"
import { InputGroup, InputGroupInput } from "./input-group"
import { Select } from "./select"
import {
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
  test("editable fields sit inset while a select keeps its button face", () => {
    const samples = [
      ["input", renderToStaticMarkup(h(Input))],
      ["textarea", renderToStaticMarkup(h(Textarea))],
      ["input-group", renderToStaticMarkup(h(InputGroup, null, h(InputGroupInput)))],
      ["select-trigger", renderToStaticMarkup(h(Select, { value: "a", placeholder: "Pick" }))],
    ]
    for (const [slot, html] of samples) {
      const classes = attr(tagOf(html, slot), "class") ?? ""
      expect(classes).toContain("rounded-lg")
      if (slot === "select-trigger") {
        expect(classes).toContain("border-border")
        expect(classes).toContain("bg-control")
        expect(classes).toContain("shadow-edge")
        expect(classes).toContain("hover:border-border-strong")
      } else {
        expect(classes).toContain("bg-field")
        expect(classes).toContain("border-field-edge")
        expect(classes).toContain("hover:border-field-edge-hover")
        expect(classes).not.toContain("shadow-edge")
      }
      expect(classes).not.toContain("border-control-edge")
      expect(classes).not.toContain("bg-input/30")
    }

    const inputClasses = attr(tagOf(samples[0][1], "input"), "class") ?? ""
    const textareaClasses = attr(tagOf(samples[1][1], "textarea"), "class") ?? ""
    const selectClasses = attr(tagOf(samples[3][1], "select-trigger"), "class") ?? ""
    expect(inputClasses).toContain("placeholder:text-faint")
    expect(inputClasses).toContain("selection:bg-signal")
    expect(inputClasses).toContain("selection:text-signal-foreground")
    expect(textareaClasses).toContain("placeholder:text-faint")
    expect(textareaClasses).toContain("selection:bg-signal")
    expect(selectClasses).toContain("data-[placeholder]:text-faint")
  })

  test("checkbox and switch use border-border-strong unchecked and signal blue when checked", () => {
    const checkbox = attr(tagOf(renderToStaticMarkup(h(Checkbox)), "checkbox"), "class") ?? ""
    expect(checkbox).toContain("border-border-strong")
    expect(checkbox).toContain("bg-control")
    expect(checkbox).toContain("data-[state=checked]:bg-signal")
    expect(checkbox).toContain("data-[state=checked]:text-signal-foreground")
    expect(checkbox).not.toContain("border-control-edge")

    const swHtml = renderToStaticMarkup(h(Switch))
    const sw = attr(tagOf(swHtml, "switch"), "class") ?? ""
    expect(sw).toContain("data-[state=unchecked]:border-border-strong")
    expect(sw).toContain("data-[state=unchecked]:bg-control")
    expect(sw).toContain("data-[state=checked]:border-signal")
    expect(sw).toContain("data-[state=checked]:bg-signal")
    expect(sw).not.toContain("border-control-edge")
    const thumb = attr(tagOf(swHtml, "switch-thumb"), "class") ?? ""
    expect(thumb).toContain("data-[state=checked]:bg-signal-foreground")
    expect(thumb).toContain("data-[state=unchecked]:bg-muted-foreground")
  })

  test("menus share Just Hub's concentric floating sheet, secondary rest ink and hairline separators", () => {
    expect(menuSurfaceClasses).toContain("rounded-xl")
    expect(menuSurfaceClasses).toContain("border-border")
    expect(menuSurfaceClasses).toContain("bg-popover")
    expect(menuSurfaceClasses).toContain("shadow-float")
    expect(popoverSurfaceClasses).toContain(menuSurfaceClasses)
    expect(popoverSurfaceClasses).toContain("max-h-(--radix-popover-content-available-height)")
    expect(popoverSurfaceClasses).toContain("max-w-(--radix-popover-content-available-width)")
    expect(menuItemClasses).toContain("rounded-lg")
    expect(menuItemClasses).toContain("text-secondary-foreground")
    expect(menuItemClasses).toContain("data-[highlighted]:text-foreground")
    expect(menuItemClasses).toContain("px-2.5")
    expect(menuSeparatorClasses).toContain("bg-hairline")
  })
})
