import { expect, test } from "bun:test"
import {
  rebaseSplitDNS,
  splitDNSDraft,
  splitDNSEffect,
  splitDNSIntent,
  splitDNSSuffix,
} from "./split-dns"

const family = (method, extra = {}) => ({
  method,
  addresses: method === "manual" ? ["192.0.2.10/24"] : [],
  dns: [],
  domains: [],
  ignoreAutoDns: false,
  ignoreAutoRoutes: false,
  routes: [{ destination: "0.0.0.0/0", gateway: "192.0.2.1", metric: 100, table: 254 }],
  ...extra,
})

const intent = {
  ipv4: family("manual", { dns: ["192.0.2.53"], domains: ["~corp.example", "lan.example"] }),
  ipv6: family("auto", { domains: ["~corp.example", "lan.example"] }),
}

test("the draft is link-level: servers of both families, routing and search domains apart", () => {
  expect(splitDNSDraft(intent)).toEqual({
    servers: "192.0.2.53",
    routing: "corp.example",
    search: "lan.example",
    exclusive: false,
  })
})

test("accepting the current profile rebases untouched fields and preserves only local edits", () => {
  const opened = rebaseSplitDNS(intent, "one")
  const latest = {
    ipv4: {
      ...intent.ipv4,
      dns: ["192.0.2.54"],
      domains: ["~corp.example", "new.example"],
      addresses: ["192.0.2.11/24"],
      ignoreAutoDns: true,
    },
    ipv6: {
      ...intent.ipv6,
      dns: ["fd00::53"],
      domains: ["~corp.example", "new.example"],
      ignoreAutoDns: true,
    },
  }
  const untouched = rebaseSplitDNS(latest, "two", opened)
  expect(untouched).toEqual(rebaseSplitDNS(latest, "two"))
  const edited = rebaseSplitDNS(latest, "two", { ...opened, routing: "private.example" })
  expect(edited).toEqual({ ...untouched, routing: "private.example" })
  const { intent: prepared } = splitDNSIntent(latest, edited)
  for (const key of ["ipv4", "ipv6"]) {
    expect(prepared[key]).toEqual({
      ...latest[key],
      domains: ["~private.example", "new.example"],
    })
  }
})

test("only divergent edits need a decision, even if another poll arrives before it", () => {
  const opened = rebaseSplitDNS(intent, "one")
  const draft = { ...opened, servers: "192.0.2.55", routing: "mine.example", search: "" }
  const latest = {
    ipv4: { ...intent.ipv4, dns: ["192.0.2.54"], domains: ["~other.example"] },
    ipv6: { ...intent.ipv6, domains: ["~other.example"] },
  }
  const rebased = rebaseSplitDNS(latest, "two", draft)
  expect(rebased.conflicts).toEqual(["servers", "routing"])
  expect(rebased.servers).toBe("192.0.2.55")
  expect(rebased.routing).toBe("mine.example")
  expect(rebased.initial).toEqual(splitDNSDraft(latest))
  const refreshed = rebaseSplitDNS(latest, "three", rebased)
  expect(refreshed.conflicts).toEqual(rebased.conflicts)
  const agreed = { ...latest, ipv4: { ...latest.ipv4, dns: ["192.0.2.55"] } }
  expect(rebaseSplitDNS(agreed, "four", refreshed).conflicts).toEqual(["routing"])
})

test("untouched per-family domains and automatic DNS preferences survive link-level edits", () => {
  const mixed = {
    ipv4: { ...intent.ipv4, domains: ["v4.example", "~corp.example"], ignoreAutoDns: true },
    ipv6: { ...intent.ipv6, domains: ["~corp.example", "v6.example"] },
  }
  const draft = splitDNSDraft(mixed)
  expect(draft.search).toBe("v4.example\nv6.example")
  expect(splitDNSIntent(mixed, draft).intent).toEqual(mixed)
  const changed = splitDNSIntent(mixed, { ...draft, routing: "new.example" }).intent
  expect(changed.ipv4).toEqual({ ...mixed.ipv4, domains: ["~new.example", "v4.example"] })
  expect(changed.ipv6).toEqual({ ...mixed.ipv6, domains: ["~new.example", "v6.example"] })
})

test("only DNS changes; servers split by family and every enabled family gets the same domains", () => {
  const { intent: next, error } = splitDNSIntent(intent, {
    servers: "10.0.0.53 fd00::53, 10.0.0.53",
    routing: "~Corp.Example. lab.example .",
    search: "",
    exclusive: true,
  })
  expect(error).toBeUndefined()
  expect(next.ipv4.dns).toEqual(["10.0.0.53"])
  expect(next.ipv6.dns).toEqual(["fd00::53"])
  expect(next.ipv4.domains).toEqual(["~corp.example", "~lab.example", "~."])
  expect(next.ipv6.domains).toEqual(next.ipv4.domains)
  expect(next.ipv4.ignoreAutoDns).toBe(true)
  expect(next.ipv4.addresses).toEqual(intent.ipv4.addresses)
  expect(next.ipv4.routes).toEqual(intent.ipv4.routes)
  expect(next.ipv6.method).toBe("auto")
})

test("a disabled family cannot carry a server, and malformed values are refused", () => {
  const v4only = { ipv4: intent.ipv4, ipv6: family("disabled", { routes: [] }) }
  expect(
    splitDNSIntent(v4only, { servers: "fd00::53", routing: "", search: "", exclusive: false })
      .error,
  ).toContain("IPv6 is disabled")
  const kept = splitDNSIntent(v4only, {
    servers: "10.0.0.53",
    routing: "corp.example",
    search: "",
    exclusive: false,
  })
  expect(kept.intent.ipv6.domains).toEqual([])
  expect(
    splitDNSIntent(intent, { servers: "dns.example", routing: "", search: "", exclusive: false })
      .error,
  ).toContain("not an IP address")
  expect(
    splitDNSIntent(intent, { servers: "", routing: "bad_name", search: "", exclusive: false })
      .error,
  ).toContain("not a DNS suffix")
  expect(
    splitDNSIntent(intent, {
      servers: "10.0.0.1 10.0.0.2 10.0.0.3 10.0.0.4 10.0.0.5 10.0.0.6 10.0.0.7 10.0.0.8 10.0.0.9",
      routing: "",
      search: "",
      exclusive: false,
    }).error,
  ).toContain("eight")
  expect(splitDNSSuffix("lan")).toBe(true)
  expect(splitDNSSuffix("-bad.example")).toBe(false)
})

test("the effect says which names go to the link and whether it stays a default route", () => {
  const routed = splitDNSEffect(
    { servers: "10.0.0.53", routing: "corp.example", search: "", exclusive: true },
    "wg0",
  )
  expect(routed.join(" ")).toContain("Names under corp.example go only to wg0's servers")
  expect(routed.join(" ")).toContain("stops using wg0 for names nothing claims")
  const everything = splitDNSEffect(
    { servers: "10.0.0.53", routing: ".", search: "", exclusive: false },
    "wg0",
  )
  expect(everything.join(" ")).toContain("default route for every name")
  const none = splitDNSEffect({ servers: "", routing: "", search: "", exclusive: true }, "wg0")
  expect(none[0]).toContain("no DNS server")
})
