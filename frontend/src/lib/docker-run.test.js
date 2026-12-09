import { describe, expect, test } from "bun:test"
import { parseDockerRun } from "./docker-run"

describe("parseDockerRun --memory-swap", () => {
  test("reads -1 as unlimited swap beside the memory limit, as the run line says it", () => {
    const parsed = parseDockerRun("docker run --memory 64m --memory-swap -1 alpine")
    expect(parsed.spec.limits).toMatchObject({ memoryMb: 64, memorySwapMb: -1 })
  })
  test("reads a figure as one", () => {
    expect(
      parseDockerRun("docker run -m 64m --memory-swap 128m alpine").spec.limits.memorySwapMb,
    ).toBe(128)
  })
})
