import { describe, expect, test } from "bun:test"
import { perSecond } from "./readings"

describe("how a figure is written", () => {
  test("a rate keeps one decimal only while it is small", () => {
    expect(perSecond(0)).toBe("0")
    expect(perSecond(0.44)).toBe("0.4")
    expect(perSecond(3)).toBe("3")
    expect(perSecond(42.7)).toBe("43")
    expect(perSecond(12_345)).toBe("12.3k")
  })
})
