import { expect, test } from "bun:test"
import { bindingFamily, parseBinding, publishedPathHref } from "./published-binding"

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
  for (const bad of ["tcp-0", "tcp-70000", "icmp-1", "tcp-80-ipv4", "8080", ""]) {
    expect(parseBinding(bad), bad).toBeUndefined()
  }
})
