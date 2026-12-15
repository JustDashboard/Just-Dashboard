import { describe, expect, test } from "bun:test"
import { copyTone } from "./holdings"

describe("how recent a database's newest dump is", () => {
  const now = Date.parse("2026-10-16T12:00:00Z")
  const ago = (hours) => new Date(now - hours * 3_600_000).toISOString()

  test("is green while the newest dump is today's, plain after, and amber past a week", () => {
    expect(copyTone(ago(3), now)).toBe("success")
    expect(copyTone(ago(30), now)).toBe("default")
    expect(copyTone(ago(24 * 8), now)).toBe("warning")
  })

  test("is plain where there is no dump, or no date to read", () => {
    expect(copyTone(undefined, now)).toBe("default")
    expect(copyTone("not a date", now)).toBe("default")
  })
})
