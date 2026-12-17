import { describe, expect, test } from "bun:test"
import { comparisonAddress, comparisonHref } from "./comparison-address"

describe("release comparison addresses", () => {
  const pair = { projectId: 7, environmentId: 12, fromReleaseId: 19, releaseId: 20 }
  test("the same two releases and their environment open from the list and a run", () => {
    for (const runId of [undefined, 84]) {
      const address = { ...pair, runId }
      const url = new URL(comparisonHref(address), "https://example.test")
      expect(url.pathname).toBe("/deploy/7/deployments/compare")
      expect(comparisonAddress("7", url.searchParams)).toEqual(address)
    }
  })
  test("a missing, repeated or non-integer id never selects a default", () => {
    for (const query of [
      "from=19&to=20",
      "environment=12&to=20",
      "environment=12&from=19",
      "environment=12&from=19&to=19",
      "environment=12&from=19&from=18&to=20",
      "environment=12&from=19&to=9007199254740993",
      "environment=0&from=19&to=20",
      "environment=12&from=3e5&to=20",
    ])
      expect(comparisonAddress("7", new URLSearchParams(query))).toBeNull()
    expect(
      comparisonAddress("bogus", new URLSearchParams("environment=12&from=19&to=20")),
    ).toBeNull()
  })
  test("a return path may name only a run of this project", () => {
    const query = new URLSearchParams("environment=12&from=19&to=20&run=//elsewhere")
    expect(comparisonAddress("7", query)?.runId).toBeUndefined()
  })
})
