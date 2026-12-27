import { describe, expect, test } from "bun:test"
import { CONTROL, choicePress } from "./choice-press"

// A press, as `choicePress` reads it: where it landed, the surface handling it
// and the modifiers held. `inside` lists the selectors the target is under.
function element(name, { inside = [], contained = true } = {}) {
  return {
    name,
    closest: (selector) => (selector === CONTROL && inside.length > 0 ? { name: inside[0] } : null),
    contains: () => contained,
  }
}

function press(target, surface, keys = {}) {
  return {
    target,
    currentTarget: surface,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    ...keys,
  }
}

describe("choicePress", () => {
  const surface = element("surface")

  test("a plain press on the surface or its words takes the choice", () => {
    expect(choicePress(press(surface, surface), { href: "/deploy/7" })).toBe("go")
    expect(choicePress(press(element("words"), surface), {})).toBe("go")
  })

  for (const key of ["metaKey", "ctrlKey", "shiftKey"]) {
    test(`${key} opens a destination in a new tab`, () => {
      expect(
        choicePress(press(element("words"), surface, { [key]: true }), { href: "/git?repo=a" }),
      ).toBe("tab")
    })
  }

  test("a modifier on a choice with nowhere to go still chooses in place", () => {
    expect(choicePress(press(surface, surface, { metaKey: true }), {})).toBe("go")
  })

  test("a press on a control inside the surface is that control's", () => {
    for (const control of [
      "button",
      "a",
      "label",
      "input",
      "[role='switch']",
      "[role^='menuitem']",
      "[role='checkbox']",
      "[contenteditable='true']",
    ]) {
      expect(CONTROL.split(", ")).toContain(control)
      const target = element("glyph", { inside: [control] })
      expect(choicePress(press(target, surface), { href: "/x" })).toBe("ignore")
      expect(choicePress(press(target, surface, { metaKey: true }), { href: "/x" })).toBe("ignore")
    }
  })

  test("a press carried up from a portal that is not on the surface is ignored", () => {
    const portal = element("menu label", { contained: false })
    const outside = { ...surface, contains: () => false }
    expect(choicePress(press(portal, outside), { href: "/x" })).toBe("ignore")
  })

  test("a press that ends a text selection is a selection", () => {
    expect(choicePress(press(surface, surface), { href: "/x", selection: "/srv/app" })).toBe(
      "ignore",
    )
  })

  test("an inner handler can claim a press", () => {
    expect(choicePress(press(surface, surface, { defaultPrevented: true }), {})).toBe("ignore")
  })

  test("a disabled choice takes no press", () => {
    expect(choicePress(press(surface, surface), { disabled: true })).toBe("ignore")
  })
})
