import { describe, expect, test } from "bun:test"
import { parseScore, scoreText, validScoreBound } from "./score"

describe("a score as typed", () => {
  test("numbers in the forms people write them", () => {
    expect(parseScore("42")).toBe(42)
    expect(parseScore(" -1.5 ")).toBe(-1.5)
    expect(parseScore(".5")).toBe(0.5)
    expect(parseScore("1e3")).toBe(1000)
    expect(parseScore("0")).toBe(0)
  })

  test("the two infinities Redis allows", () => {
    expect(parseScore("inf")).toBe("inf")
    expect(parseScore("+INF")).toBe("inf")
    expect(parseScore("-inf")).toBe("-inf")
    expect(parseScore("Infinity")).toBe("inf")
  })

  test("nothing, a word, NaN and an overflow are not scores", () => {
    for (const typed of ["", " ", "abc", "nan", "1,5", "1e999", "0x10", "1 2"]) {
      expect(parseScore(typed)).toBeNull()
    }
  })

  test("a score is written as it is", () => {
    expect(scoreText(1.5)).toBe("1.5")
    expect(scoreText("inf")).toBe("inf")
    expect(scoreText(undefined)).toBe("")
  })
})

test("score bounds allow open ends and exclusions without changing a member score", () => {
  for (const bound of ["", "-inf", "+inf", "(0", "(-12.25", "1e+6", "(inf"])
    expect(validScoreBound(bound)).toBe(true)
  for (const bound of ["NaN", "((2", "12x", "(infinity", "-infinity", "1.2.3"])
    expect(validScoreBound(bound)).toBe(false)
  expect(parseScore("(2")).toBeNull()
})
