import { expect, test } from "bun:test"
import {
  bindingFamily,
  parseBinding,
  publishedPathHref,
  matchingPublications,
} from "./published-binding"

test("a binding's family is IPv6 when Docker says so or its address is one", () => {
  expect(bindingFamily("0.0.0.0")).toBe("inet")
  expect(bindingFamily("::")).toBe("inet6")
  expect(bindingFamily(undefined, true)).toBe("inet6")
  expect(bindingFamily(undefined)).toBe("inet")
})

test("a published port's path page is named by protocol, port and family, and read back", () => {
  const v4 = { protocol: "tcp", hostPort: 8080, family: "inet" }
  const v6 = { protocol: "udp", hostPort: 53, family: "inet6" }
  expect(publishedPathHref("abc123", v4)).toBe("/docker/containers/abc123/published/tcp-8080")
  expect(publishedPathHref("abc123", v6)).toBe("/docker/containers/abc123/published/udp-53-ipv6")
  expect(parseBinding("tcp-8080")).toEqual(v4)
  expect(parseBinding("udp-53-ipv6")).toEqual(v6)
  for (const bad of ["sctp-80", "tcp-0", "tcp-70000", "icmp-1", "tcp-80-ipv4", "8080", ""]) {
    expect(parseBinding(bad), bad).toBeUndefined()
  }
})

test("a trace resolves exactly one protocol and family, preserving ambiguous matches", () => {
  const binding = { hostPort: 8080, protocol: "tcp", family: "inet" }
  const v4 = { hostIp: "127.0.0.1", hostPort: 8080, containerPort: 80, protocol: "tcp" }
  const v6 = { ...v4, hostIp: "::" }
  const ports = [v4, v6, { containerPort: 8080, protocol: "tcp" }]
  expect(matchingPublications(ports, binding)).toEqual([v4])
  expect(matchingPublications(ports, { ...binding, family: "inet6" })).toEqual([v6])
  expect(matchingPublications(ports, { ...binding, protocol: "udp" })).toEqual([])
  expect(matchingPublications(ports, { ...binding, hostPort: 80 })).toEqual([])
  expect(matchingPublications(undefined, binding)).toEqual([])
  const other = { ...v4, hostIp: "10.0.0.1" }
  expect(matchingPublications([...ports, other], binding)).toEqual([v4, other])
})
