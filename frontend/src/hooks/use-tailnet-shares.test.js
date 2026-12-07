import { describe, expect, test } from "bun:test"
import { onThisServer, shareOf } from "./use-tailnet-shares"

describe("onThisServer", () => {
  test("is true only for a page opened on this server's loopback", () => {
    for (const host of ["localhost", "127.0.0.1", "127.0.1.1", "[::1]", "::1"]) {
      expect(onThisServer(host)).toBe(true)
    }
    for (const host of [
      "node.tail1234.ts.net",
      "100.101.102.103",
      "dash.example.com",
      "127.0.0.1.nip.io",
    ]) {
      expect(onThisServer(host)).toBe(false)
    }
  })
})

describe("shareOf", () => {
  const shares = [
    { id: 1, containerId: "a", upstreamPort: 43589 },
    { id: 2, containerId: "b", upstreamPort: 38075 },
  ]
  test("finds the share of the container that holds the port now", () => {
    expect(shareOf(shares, "a", 43589)?.id).toBe(1)
    expect(shareOf(shares, "a", 38075)).toBeUndefined()
    expect(shareOf(shares, undefined, 43589)).toBeUndefined()
    expect(shareOf(undefined, "a", 43589)).toBeUndefined()
  })
})
