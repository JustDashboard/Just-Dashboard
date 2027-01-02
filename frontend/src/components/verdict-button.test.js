import { expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Status } from "./status-dot"
import { VerdictButton } from "./verdict-button"

const draw = (pressed) =>
  renderToStaticMarkup(
    h(
      VerdictButton,
      { pressed, onPress() {} },
      h(Status, { tone: "danger", label: "2 containers failing" }),
    ),
  )

test("a verdict that opens another page has no toggle state", () => {
  const action = draw()
  expect(action).toContain('type="button"')
  expect(action).not.toContain("aria-pressed=")
  expect(action).toContain("2 containers failing")
})

test("both filter states have one control with the same visible words", () => {
  for (const pressed of [true, false]) {
    const filter = draw(pressed)
    expect(filter.match(/<button/g)).toHaveLength(1)
    expect(filter).toContain(`aria-pressed="${pressed}"`)
    expect(filter).toContain("2 containers failing")
    expect(filter).not.toContain("aria-label=")
  }
})
