import { describe, expect, test } from "bun:test"
import {
  findPort,
  foldDualStack,
  keyHref,
  parsePortKey,
  parseSocketParam,
  portHref,
  portKey,
} from "./ports"

const listener = (overrides) => ({
  protocol: "tcp",
  family: "ipv4",
  address: "0.0.0.0",
  port: 443,
  pid: 812,
  process: "nginx",
  scope: "all",
  reach: "all",
  network: "all",
  exposed: true,
  ...overrides,
})

const sshd = listener({ port: 22, process: "sshd" })
const sshd6 = { ...sshd, family: "ipv6", address: "::" }
const stub = listener({
  protocol: "udp",
  address: "127.0.0.53",
  port: 53,
  pid: 400,
  process: "systemd-resolve",
  reach: "loopback",
  network: "loopback",
  exposed: false,
})
const stub2 = { ...stub, address: "127.0.0.54" }
const caddy = listener({
  address: "100.110.34.31",
  port: 8443,
  pid: 2066,
  process: "caddy",
  reach: "network",
  network: "tailnet",
  interface: "tailscale0",
})

describe("a port's page key", () => {
  const all = foldDualStack([sshd, sshd6, stub, stub2, caddy])

  test("is the protocol and port where one row holds them", () => {
    expect(portKey(all[0], all)).toBe("tcp-22")
    expect(portHref(all[0], all)).toBe("/proxy/ports/tcp-22")
    expect(portHref(all[0], all, "clients")).toBe("/proxy/ports/tcp-22?tab=clients")
    expect(portHref(all[0], all, "reach")).toBe("/proxy/ports/tcp-22")
  })

  test("carries the address where two rows share the protocol and port", () => {
    const [, first, second] = all
    expect(portKey(first, all)).toBe("udp-53-127.0.0.53")
    expect(portKey(second, all)).toBe("udp-53-127.0.0.54")
  })

  test("parses back, and refuses what is not a port", () => {
    expect(parsePortKey("tcp-443")).toEqual({ protocol: "tcp", port: 443, address: undefined })
    expect(parsePortKey("udp-53-127.0.0.53")).toEqual({
      protocol: "udp",
      port: 53,
      address: "127.0.0.53",
    })
    expect(parsePortKey("tcp-22-::")).toEqual({ protocol: "tcp", port: 22, address: "::" })
    expect(parsePortKey("sctp-1")).toBeUndefined()
    expect(parsePortKey("tcp-70000")).toBeUndefined()
    expect(parsePortKey("443")).toBeUndefined()
  })

  test("finds its row by either address of a folded pair, and the port alone where one row holds it", () => {
    expect(findPort(all, parsePortKey("tcp-22"))?.process).toBe("sshd")
    expect(findPort(all, parsePortKey("tcp-22-::"))).toBe(all[0])
    expect(findPort(all, parsePortKey("udp-53-127.0.0.54"))).toBe(all[2])
    // A link written while a second row shared the port still opens it.
    expect(findPort(all, parsePortKey("tcp-8443-100.64.0.9"))?.process).toBe("caddy")
    // Two rows, and an address neither has: no guess.
    expect(findPort(all, parsePortKey("udp-53-127.0.0.99"))).toBeUndefined()
    expect(findPort(all, parsePortKey("udp-53"))).toBe(all[1])
    expect(findPort(all, parsePortKey("tcp-9999"))).toBeUndefined()
  })
})

describe("the side sheet's old address", () => {
  test("reads the page's own spelling and the host diagnostic's", () => {
    expect(parseSocketParam("tcp:0.0.0.0:5432")).toEqual({
      protocol: "tcp",
      address: "0.0.0.0",
      port: 5432,
    })
    expect(parseSocketParam("tcp::::22")).toEqual({ protocol: "tcp", address: "::", port: 22 })
    expect(parseSocketParam("tcp-ipv4-0.0.0.0-22")).toEqual({
      protocol: "tcp",
      address: "0.0.0.0",
      port: 22,
    })
    expect(parseSocketParam("udp-ipv6-fe80::1%eth0-546")).toEqual({
      protocol: "udp",
      address: "fe80::1%eth0",
      port: 546,
    })
    expect(parseSocketParam("nonsense")).toBeUndefined()
    expect(parseSocketParam("icmp:0.0.0.0:1")).toBeUndefined()
  })

  test("opens the page it names", () => {
    expect(keyHref(parseSocketParam("tcp:0.0.0.0:5432"))).toBe("/proxy/ports/tcp-5432-0.0.0.0")
    expect(keyHref(parseSocketParam("tcp::::22"))).toBe("/proxy/ports/tcp-22-%3A%3A")
  })
})
