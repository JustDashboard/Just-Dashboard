import { describe, expect, test } from "bun:test"
import {
  changeWords,
  coreCount,
  coresAgainst,
  coresWords,
  crashed,
  exitWords,
  imageShortId,
  imageWords,
  listeningAgo,
} from "./words"

describe("exitWords", () => {
  // The three signals a stop sends read as a stop, not as a failure.
  test("names the signals a stop sends", () => {
    expect(exitWords(0)).toBe("exited cleanly")
    expect(exitWords(130)).toBe("interrupted")
    expect(exitWords(137)).toBe("killed")
    expect(exitWords(143)).toBe("stopped")
    expect(exitWords(1)).toBe("exit 1")
  })

  test("says a kill for memory, and nothing for an unknown exit", () => {
    expect(exitWords(137, true)).toBe("killed for memory")
    expect(exitWords(undefined, true)).toBe("killed for memory")
    expect(exitWords(undefined)).toBeUndefined()
  })

  test("calls only the program's own failures a crash", () => {
    expect(crashed(1)).toBe(true)
    expect(crashed(2)).toBe(true)
    expect(crashed(0)).toBe(false)
    expect(crashed(137)).toBe(false)
    expect(crashed(143)).toBe(false)
  })
})

describe("changeWords", () => {
  const event = (action, over = {}) => ({ action, level: "info", ...over })

  test("says a health event the same way on every page", () => {
    expect(changeWords(event("health_status: unhealthy"))).toEqual({
      verb: "failing its check",
      tone: "danger",
    })
    expect(changeWords(event("health_status: healthy"))).toEqual({
      verb: "passing its check again",
      tone: "running",
    })
  })

  test("a die is a failure only when the program failed", () => {
    expect(changeWords(event("die", { level: "error", exitCode: "1" }))).toEqual({
      verb: "exited 1",
      tone: "danger",
    })
    expect(changeWords(event("die", { level: "error", exitCode: "137" }))).toEqual({
      verb: "killed",
      tone: "stopped",
    })
    expect(changeWords(event("die"))).toEqual({ verb: "exited", tone: "stopped" })
    expect(changeWords(event("die", { exitCode: "1" }), true)).toEqual({
      verb: "killed for memory",
      tone: "danger",
    })
  })

  test("leaves out what a reader does not need", () => {
    expect(changeWords(event("exec_start"))).toBeUndefined()
    expect(changeWords(event("kill"))).toBeUndefined()
    expect(changeWords(event("stop"))).toBeUndefined()
  })
})

describe("imageWords and imageShortId", () => {
  test("a tag is said, a pinned digest is not", () => {
    expect(imageWords("nginx:alpine")).toBe("nginx:alpine")
    expect(imageWords(`registry.gitlab.com/acme/shop:2.4.0@sha256:${"ab".repeat(32)}`)).toBe(
      "registry.gitlab.com/acme/shop:2.4.0",
    )
    expect(imageWords(`sha256:${"5f".repeat(32)}`)).toBeUndefined()
    expect(imageWords("")).toBeUndefined()
  })

  test("an image known only by its digest is its twelve-character id", () => {
    expect(imageShortId(`sha256:5f1c2b9d8e7a${"0".repeat(52)}`)).toBe("5f1c2b9d8e7a")
    expect(imageShortId("nginx:alpine")).toBeUndefined()
    expect(imageShortId(`nginx@sha256:${"ab".repeat(32)}`)).toBeUndefined()
  })
})

test("a limit of cores is said at the figure's precision, and the figure against it", () => {
  expect(coreCount(2)).toBe("2")
  expect(coreCount(1.5)).toBe("1.5")
  expect(coreCount(0.333)).toBe("0.33")
  expect(coreCount(0.5)).toBe("0.5")
  expect(coreCount(12)).toBe("12")
  expect(coresWords(1)).toBe("1 core")
  expect(coresWords(0.333)).toBe("0.33 cores")
  expect(coresAgainst("1.9 cores", 2)).toBe("1.9 of 2 cores")
  expect(coresAgainst("1.0 cores", 1)).toBe("1 of 1 core")
  expect(coresAgainst("2.0 cores", 1.5)).toBe("2 of 1.5 cores")
  expect(coresAgainst("0.12 cores", 0.333)).toBe("0.12 of 0.33 cores")
  expect(coresAgainst("idle", 2)).toBe("idle")
  expect(coresAgainst("0.40 cores", 0)).toBe("0.40 cores")
})

// "since the dashboard began listening, …", on the overview's Activity and a
// container's Recent: a moment at first, then whole minutes.
describe("listeningAgo", () => {
  const NOW = Date.UTC(2026, 10, 30, 12)

  test("says a moment in the first seconds, and for a clock a little ahead", () => {
    expect(listeningAgo(NOW, NOW)).toBe("a moment ago")
    expect(listeningAgo(NOW - 44_000, NOW)).toBe("a moment ago")
    expect(listeningAgo(NOW + 5_000, NOW)).toBe("a moment ago")
  })

  test("then whole minutes", () => {
    expect(listeningAgo(NOW - 45_000, NOW)).toBe("1m ago")
    expect(listeningAgo(NOW - 119_000, NOW)).toBe("1m ago")
    expect(listeningAgo(NOW - (12 * 60 + 30) * 1000, NOW)).toBe("12m ago")
    expect(listeningAgo(NOW - (2 * 3600 + 5 * 60 + 30) * 1000, NOW)).toBe("2h 5m ago")
  })
})
