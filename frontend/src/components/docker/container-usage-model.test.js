import { describe, expect, test } from "bun:test"
import {
  exitCounts,
  exitWords,
  memoryReading,
  needsMemoryLimit,
  processorReading,
} from "./container-usage-model"

const MiB = 2 ** 20
const GiB = 2 ** 30
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0)
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString()
const ev = (seconds, action, over = {}) => ({
  time: at(seconds),
  type: "container",
  action,
  name: "web",
  id: "web-id",
  message: `web ${action}`,
  level: "info",
  source: "daemon",
  ...over,
})

describe("memoryReading", () => {
  test("says the limit beside the reading it limits", () => {
    const reading = memoryReading(512 * MiB, GiB)
    expect(reading.words).toBe("512.0 MB of 1.0 GB allowed")
    expect(reading.hint).toBe("50% of its limit")
    expect(reading.tone).toBe("default")
    expect(memoryReading(950 * MiB, GiB).tone).toBe("danger")
  })

  test("without a limit the server is the denominator", () => {
    const reading = memoryReading(512 * MiB, 0, 3.2)
    expect(reading.words).toMatch(/· no limit$/)
    expect(reading.hint).toBe("3.2% of this server")
    expect(reading.tone).toBe("default")
  })
})

describe("processorReading", () => {
  test("says cores against the quota", () => {
    const reading = processorReading(42, 2, 8, 0)
    expect(reading.words).toBe("0.42 of 2 cores allowed")
    expect(reading.hint).toBe("21% of its quota")
  })

  test("throttling outranks the share", () => {
    const reading = processorReading(198, 2, 8, 30)
    expect(reading.hint).toBe("throttled in 30% of periods")
    expect(reading.tone).toBe("danger")
    expect(processorReading(100, 2, 8, 6).tone).toBe("warning")
  })

  test("with no quota it is a share of the server", () => {
    const reading = processorReading(42, 0, 8, null)
    expect(reading.words).toBe("0.42 cores · no quota")
    expect(reading.hint).toBe("of 8 on this server")
  })
})

describe("exitCounts", () => {
  test("a restart loop counts each exit, and a clean stop is not trouble", () => {
    const events = []
    for (let i = 0; i < 4; i++) {
      events.push(ev(i * 10, "start"), ev(i * 10 + 2, "die", { exitCode: "1" }))
    }
    events.push(ev(100, "start"), ev(200, "die", { exitCode: "0" }))
    const counts = exitCounts(events)
    expect(counts.crashes).toBe(4)
    expect(counts.kills).toBe(0)
    expect(exitWords(counts).words).toBe("Crashed 4 times")
  })

  test("a kill for memory is said first", () => {
    const counts = exitCounts([
      ev(0, "start"),
      ev(5, "oom"),
      ev(5.1, "die", { exitCode: "137" }),
      ev(9, "start"),
      ev(20, "die", { exitCode: "1" }),
    ])
    expect(counts.kills).toBe(1)
    expect(counts.crashes).toBe(1)
    expect(counts.last).toBe(at(20))
    const words = exitWords(counts)
    expect(words.words).toBe("Killed for memory once")
    expect(words.extra).toBe("crashed once")
    expect(words.tone).toBe("danger")
  })

  test("Docker's flag stands for a kill the feed no longer holds", () => {
    expect(exitCounts([], true).kills).toBe(1)
    expect(exitWords(exitCounts([])).words).toBe("No crashes")
  })
})

describe("needsMemoryLimit", () => {
  test("only where the missing limit cost something or is about to", () => {
    expect(needsMemoryLimit(0, 1, 2)).toBe(true)
    expect(needsMemoryLimit(0, 0, 30)).toBe(true)
    expect(needsMemoryLimit(0, 0, 4)).toBe(false)
    expect(needsMemoryLimit(GiB, 3, 40)).toBe(false)
  })
})
