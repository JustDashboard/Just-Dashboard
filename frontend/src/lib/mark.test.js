import { describe, expect, test } from "bun:test"
import { mark } from "./mark"

function box() {
  const marks = new Set()
  return {
    marks,
    toggleAttribute: (name, on) => void (on ? marks.add(name) : marks.delete(name)),
  }
}

describe("a mark on a box", () => {
  test("is there for as long as the part that asked for it", () => {
    const page = box()
    const gone = mark(page, "data-named")
    expect([...page.marks]).toEqual(["data-named"])
    gone()
    expect([...page.marks]).toEqual([])
  })

  test("stays while another part still wants it", () => {
    const page = box()
    const first = mark(page, "data-holds")
    const second = mark(page, "data-holds")
    first()
    expect([...page.marks]).toEqual(["data-holds"])
    second()
    expect([...page.marks]).toEqual([])
  })

  test("says nothing of another mark, or of another box", () => {
    const [page, other] = [box(), box()]
    const named = mark(page, "data-named")
    mark(page, "data-holds")
    mark(other, "data-named")
    named()
    expect([...page.marks]).toEqual(["data-holds"])
    expect([...other.marks]).toEqual(["data-named"])
  })
})
