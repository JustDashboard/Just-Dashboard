import { expect, test } from "bun:test"
import { asPrefix, covers, heldBy, heldSentence, isBanValue, sourceLabel } from "./blocks"

const view = {
  distinct: 3,
  duplicated: 1,
  covered: 1,
  communityOnly: 0,
  truncated: false,
  engines: [],
  entries: [
    {
      value: "203.0.113.9",
      range: false,
      engines: ["crowdsec", "fail2ban"],
      sources: [
        { engine: "fail2ban", ref: "sshd" },
        { engine: "crowdsec", ref: "11", detail: "crowdsecurity/ssh-bf", origin: "crowdsec" },
      ],
      coveredBy: ["203.0.113.0/24"],
    },
    {
      value: "203.0.113.0/24",
      range: true,
      engines: ["firewall"],
      sources: [{ engine: "firewall", ref: "1", detail: "deny" }],
    },
    {
      value: "2001:db8:bad::/48",
      range: true,
      engines: ["crowdsec"],
      sources: [{ engine: "crowdsec", ref: "18", origin: "CAPI", community: true }],
    },
  ],
}

test("an address is matched exactly and by the ranges that contain it", () => {
  const held = heldBy("203.0.113.9", view)
  expect(held.same?.value).toBe("203.0.113.9")
  expect(held.inside.map((e) => e.value)).toEqual(["203.0.113.0/24"])
  expect(heldBy("203.0.113.200", view).same).toBeUndefined()
  expect(heldBy("203.0.113.200", view).inside).toHaveLength(1)
  expect(heldBy("2001:db8:bad::1", view).inside[0].value).toBe("2001:db8:bad::/48")
  expect(heldBy("198.51.100.4", view)).toEqual({ inside: [] })
})

test("half-typed input and a missing view hold nothing", () => {
  expect(heldBy("203.0.", view)).toEqual({ inside: [] })
  expect(heldBy("203.0.113.9", undefined)).toEqual({ inside: [] })
  expect(heldSentence("", view)).toBeUndefined()
})

test("the dialog sentence names every engine already refusing the address", () => {
  expect(heldSentence("203.0.113.9", view)).toBe(
    "203.0.113.9 is already held by fail2ban sshd, CrowdSec #11, and inside 203.0.113.0/24 (the firewall).",
  )
  expect(heldSentence("198.51.100.4", view)).toBeUndefined()
  expect(sourceLabel(view.entries[2].sources[0])).toBe("CrowdSec #18 (community)")
  expect(asPrefix("2001:db8::1")).toBe("2001:db8::1/128")
})

test("an address is covered by itself and by any range it sits in, IPv6 too", () => {
  expect(covers("100.64.0.0/10", "100.110.34.9")).toBe(true)
  expect(covers("100.110.34.9", "100.110.34.9")).toBe(true)
  expect(covers("2001:db8::/32", "2001:db8::7")).toBe(true)
  expect(covers("203.0.113.0/24", "100.110.34.9")).toBe(false)
  expect(covers("2001:db8::/32", "100.110.34.9")).toBe(false)
  expect(covers("203.0.11", "100.110.34.9")).toBe(false)
  expect(covers("", "100.110.34.9")).toBe(false)
})

test("an IPv4 address written in IPv6 is the IPv4 address it is", () => {
  // A dual-stack listener reports the reader as ::ffff:a.b.c.d.
  expect(covers("100.64.0.0/10", "::ffff:100.110.34.9")).toBe(true)
  expect(covers("::ffff:100.110.34.9", "100.110.34.9")).toBe(true)
  expect(covers("::ffff:100.64.0.0/106", "100.110.34.9")).toBe(true)
  expect(covers("203.0.113.0/24", "::ffff:100.110.34.9")).toBe(false)
  expect(asPrefix("::FFFF:192.0.2.6")).toBe("192.0.2.6/32")
  expect(isBanValue("::ffff:192.0.2.0/64")).toBe(false)
  expect(heldBy("::ffff:203.0.113.9", view).same?.value).toBe("203.0.113.9")
})

test("a ban takes an address or a range, and nothing half-typed", () => {
  expect(isBanValue("203.0.113.9")).toBe(true)
  expect(isBanValue(" 198.51.100.0/24 ")).toBe(true)
  expect(isBanValue("2001:db8::7")).toBe(true)
  expect(isBanValue("2001:db8::/32")).toBe(true)
  expect(isBanValue("203.0.113")).toBe(false)
  expect(isBanValue("not-an-address")).toBe(false)
  expect(isBanValue("203.0.113.0/33")).toBe(false)
  expect(isBanValue("")).toBe(false)
})
