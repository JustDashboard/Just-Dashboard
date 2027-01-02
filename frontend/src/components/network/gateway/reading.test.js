import { expect, test } from "bun:test"
import {
  checkGatewayEntry,
  forwardRequest,
  forwardTitle,
  gatewayReview,
  hostPort,
  natRequest,
  ownerOf,
  sourcesWord,
  splitList,
  targetProduct,
  translationEffect,
} from "./reading"

test("only the current gateway check can show impacts or permit saving", () => {
  const request = { body: "first draft", attempt: 0 }
  const preview = { valid: true, impacts: [], flows: [] }
  const answer = { request, preview }
  expect(gatewayReview(request, answer)).toEqual({ pending: false, canSave: true, preview })
  expect(gatewayReview(undefined, answer)).toEqual({ pending: false, canSave: false })
  expect(gatewayReview(request)).toEqual({ pending: true, canSave: false })
  // Changing the draft, restoring it and trying again all start new checks.
  for (const next of [{ ...request, body: "edited" }, { ...request }, { ...request, attempt: 1 }]) {
    expect(gatewayReview(next, answer)).toEqual({ pending: true, canSave: false })
    expect(gatewayReview(next, { request, error: new Error("old error") })).toEqual({
      pending: true,
      canSave: false,
    })
  }
})

test("a gateway preview must succeed and the host must accept the translation", () => {
  const request = { body: "draft", attempt: 0 }
  const preview = { valid: true, impacts: [], flows: [] }
  const failed = new Error("Preview unavailable")
  expect(gatewayReview(request, { request, error: failed })).toEqual({
    pending: false,
    canSave: false,
    error: failed,
  })
  for (const result of [
    undefined,
    {},
    { valid: true },
    { ...preview, valid: false },
    { ...preview, error: "Bad port" },
  ]) {
    const review = gatewayReview(request, { request, preview: result })
    expect(review.canSave).toBe(false)
    expect(review.error).toBeInstanceOf(Error)
  }
  const impacts = [{ severity: "warning", kind: "listener", message: "A listener would move." }]
  const review = () => gatewayReview(request, { request, preview: { ...preview, impacts } })
  expect(review().canSave).toBe(true)
  impacts.push({ severity: "refused", kind: "collision", message: "Port already forwarded." })
  expect(review().canSave).toBe(false)
  expect(review().preview.impacts).toEqual(impacts)
})

const forward = (fields) => ({
  id: 1,
  name: "Website",
  protocol: "tcp",
  interface: "",
  ports: "8080",
  target: "10.0.4.5",
  targetPort: "80",
  sources: [],
  sourceNat: "auto",
  masquerade: false,
  enabled: true,
  packets: 0,
  bytes: 0,
  createdAt: "",
  ...fields,
})

test("the entry that was reviewed can gain traffic and evidence but cannot change targets", () => {
  const opened = forward({})
  const refreshed = forward({ packets: 70, check: { current: true } })
  expect(() => checkGatewayEntry(opened, refreshed, forwardRequest)).not.toThrow()
  for (const change of [
    { id: 2 },
    { target: "10.0.4.7" },
    { enabled: false },
    { sources: ["::1"] },
  ])
    expect(() => checkGatewayEntry(opened, forward(change), forwardRequest)).toThrow("Reopen")
  const nat = { id: 2, name: "LAN", source: "10.0.4.0/24", enabled: true, interface: "eth0" }
  expect(() => checkGatewayEntry(nat, { ...nat, destinations: [] }, natRequest)).not.toThrow()
  expect(() => checkGatewayEntry(nat, { ...nat, interface: "eth1" }, natRequest)).toThrow("Reopen")
})

test("a forward is named by its public port and its target", () => {
  expect(forwardTitle(forward({}))).toBe(":8080 → 10.0.4.5:80")
  expect(forwardTitle(forward({ targetPort: "" }))).toBe(":8080 → 10.0.4.5:8080")
  expect(hostPort("2001:db8::5", "443")).toBe("[2001:db8::5]:443")
})

test("the product that answers is read from the target's port, not the public one", () => {
  expect(targetProduct({ ports: "8080", targetPort: "5432" })).toBe("postgresql")
  expect(targetProduct({ ports: "25565", targetPort: "" })).toBe("minecraft-java")
  expect(targetProduct({ ports: "8000-8010", targetPort: "" })).toBeUndefined()
})

test("saving a forward unchanged sends every field, and the switch only when it moved", () => {
  const f = forward({ sources: ["203.0.113.0/24"] })
  expect(forwardRequest(f)).toEqual({
    name: "Website",
    protocol: "tcp",
    interface: "",
    ports: "8080",
    target: "10.0.4.5",
    targetPort: "80",
    sourceNat: "auto",
    sources: ["203.0.113.0/24"],
  })
  expect(forwardRequest(f, false).enabled).toBe(false)
})

test("sources are read from commas and spaces alike", () => {
  expect(splitList("203.0.113.0/24, 198.51.100.7  192.0.2.1,")).toEqual([
    "203.0.113.0/24",
    "198.51.100.7",
    "192.0.2.1",
  ])
  expect(sourcesWord([])).toBe("anyone")
  expect(sourcesWord(["a", "b", "c", "d"])).toBe("a, b +2")
})

test("an owner's word names the product and the device", () => {
  expect(ownerOf("wireguard:wg0")).toEqual({
    product: "wireguard",
    name: "WireGuard",
    device: "wg0",
  })
})

test("an entry's readiness reads installed apart from reachable", async () => {
  const { readinessWord, reachabilityWord } = await import("./reading")
  const base = {
    policy: "installed",
    rules: 1,
    expected: 1,
    forwarding: true,
    admission: "present",
    ready: true,
    reachability: "unverified",
    reason: "",
  }
  expect(readinessWord(base).label).toBe("Installed")
  expect(reachabilityWord(base)).toBe("reachability unmeasured")
  expect(readinessWord({ ...base, reachability: "verified" }).tone).toBe("success")
  expect(readinessWord({ ...base, reachability: "failed" }).tone).toBe("danger")
  expect(readinessWord({ ...base, ready: false, admission: "absent" }).label).toBe(
    "Admission missing",
  )
  expect(readinessWord({ ...base, forwarding: false, ready: false }).label).toBe("Forwarding off")
  expect(readinessWord({ ...base, policy: "partial", ready: false }).label).toBe("Partly installed")
  expect(readinessWord({ ...base, policy: "disabled" }).label).toBe("Switched off")
  expect(reachabilityWord({ ...base, policy: "disabled" })).toBeUndefined()
  expect(readinessWord(undefined).label).toBe("Unknown")
})

test("a NAT entry says how it goes out, and saves its mode unchanged", async () => {
  const { natWord, natRequest, natMode } = await import("./reading")
  const nat = (fields) => ({
    id: 1,
    name: "lab",
    source: "10.0.0.0/24",
    interface: "eth0",
    toAddress: "",
    owner: "",
    enabled: true,
    packets: 0,
    bytes: 0,
    createdAt: "",
    ...fields,
  })
  expect(natWord(nat({}))).toBe("masqueraded")
  expect(natWord(nat({ toAddress: "203.0.113.5" }))).toBe("as 203.0.113.5")
  expect(natWord(nat({ destinations: ["192.0.2.0/24"] }))).toBe(
    "masqueraded · only to 192.0.2.0/24",
  )
  expect(natWord(nat({ destinations: ["192.0.2.0/24", "198.51.100.0/24"] }))).toBe(
    "masqueraded · only to 2 networks",
  )
  expect(natWord(nat({ mode: "one-to-one", translated: "203.0.113.25/32" }))).toBe(
    "one-to-one with 203.0.113.25/32",
  )
  expect(natWord(nat({ mode: "nptv6", translated: "2001:db8:3::/48" }))).toBe(
    "IPv6 prefix ↔ 2001:db8:3::/48",
  )
  expect(natMode(nat({ toAddress: "203.0.113.5" }))).toBe("snat")
  expect(natRequest(nat({ mode: "one-to-one", translated: "203.0.113.25/32" }), false)).toEqual({
    name: "lab",
    source: "10.0.0.0/24",
    interface: "eth0",
    toAddress: "",
    mode: "one-to-one",
    translated: "203.0.113.25/32",
    destinations: [],
    enabled: false,
  })
})

test("totals, checks and evidence read as sentences", async () => {
  const { totalWord, checkWord, externalWord, impactTone, layerTone, flowWord } =
    await import("./reading")
  expect(
    totalWord({ packets: 1200, bytes: 0, since: "2026-10-03", resets: 2 }, () => "3 Oct"),
  ).toBe("1.2k packets since 3 Oct, across 2 reloads")
  expect(totalWord({ packets: 5, bytes: 0, since: null, resets: 0 }, () => "")).toBe("5 packets")
  expect(totalWord(undefined, () => "")).toBeUndefined()
  expect(checkWord({ status: "refused", target: "10.0.0.5:80" })).toBe(
    "10.0.0.5:80 refused the connection",
  )
  expect(
    externalWord({ status: "connected", vantage: "A", address: "2001:db8::5", port: 443 }),
  ).toBe("A connected to [2001:db8::5]:443")
  expect(impactTone({ severity: "refused" })).toBe("danger")
  expect(layerTone("restricted")).toBe("default")
  expect(flowWord({ verdict: "unknown" })).toBe("A checked layer may drop it")
})

test("a phone forward leads with exposure even when its name and source list are long", async () => {
  const { forwardFacts } = await import("./reading")
  const f = { name: "Long name", protocol: "tcp", interface: "", sources: [] }
  expect(forwardFacts(f, true)).toEqual(["TCP", "anyone", "any device", "Long name"])
  f.sources = ["2001:db8:100::/48", "192.0.2.0/24"]
  expect(forwardFacts(f, true)[1]).toBe("2 sources")
  expect(forwardFacts(f, false)[1]).toBe(f.sources.join(", "))
})

test("a translation review keeps both endpoints, family, direction and any source restriction", () => {
  const incoming = translationEffect(
    forwardRequest(
      forward({
        target: "2001:db8::8",
        interface: "wan0",
        sourceNat: "never",
        targetPort: "443",
        sources: ["2001:db8:8::/48", "2001:db8:9::/48", "2001:db8:a::/48"],
      }),
    ),
  )
  expect(incoming).toContain("TCP on wan0 :8080 → [2001:db8::8]:443")
  expect(incoming).toContain("2001:db8:a::/48")
  expect(incoming).toContain("keep the visitor’s address")
  const outgoing = { source: "10.0.0.0/24", interface: "wan1", destinations: ["192.0.2.0/24"] }
  expect(translationEffect(outgoing)).toContain("outbound, only to 192.0.2.0/24")
  expect(translationEffect({ ...outgoing, toAddress: "203.0.113.1" })).toContain(
    "10.0.0.0/24 → 203.0.113.1",
  )
  expect(
    translationEffect({
      source: "fd00::/64",
      interface: "wan0",
      mode: "nptv6",
      translated: "2001:db8:1::/64",
    }),
  ).toBe("IPv6 on wan0 · fd00::/64 ↔ 2001:db8:1::/64 · both directions")
})
