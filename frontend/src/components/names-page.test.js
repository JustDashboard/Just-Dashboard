import { describe, expect, test } from "bun:test"
import { nameThePane } from "./names-page"

function pane() {
  const marks = new Set()
  return {
    marks,
    toggleAttribute: (name, on) => void (on ? marks.add(name) : marks.delete(name)),
  }
}
const lineIn = (at) => ({ closest: () => at })

describe("the line that names a page", () => {
  test("marks its pane for as long as it is there", () => {
    const main = pane()
    const gone = nameThePane(lineIn(main))
    expect([...main.marks]).toEqual(["data-named"])
    gone()
    expect([...main.marks]).toEqual([])
  })

  test("leaves the mark while another line still names the page", () => {
    const main = pane()
    const first = nameThePane(lineIn(main))
    const second = nameThePane(lineIn(main))
    first()
    expect([...main.marks]).toEqual(["data-named"])
    second()
    expect([...main.marks]).toEqual([])
  })

  test("outside a pane, as on the sign-in page, has nothing to mark", () => {
    expect(nameThePane(lineIn(null))).toBeUndefined()
    expect(nameThePane(null)).toBeUndefined()
  })
})
