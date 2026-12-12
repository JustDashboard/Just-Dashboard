import { expect, test } from "bun:test"
import {
  dropShare,
  endpoint,
  filterEvents,
  filterSignatures,
  refusedOutcome,
  ruleAgeDays,
  severityWord,
  signaturesOf,
  suricataFacts,
  suricataFindings,
} from "./suricata-model"

const NOW = Date.parse("2026-12-11T12:00:00Z")

const view = (overrides) => ({
  installed: true,
  active: true,
  version: "7.0.10",
  mode: "ids",
  alerts: [],
  scanned: 0,
  bySeverity: [],
  topSignatures: [],
  rulesLoaded: 48000,
  logPath: "/var/log/suricata/eve.json",
  interfaces: { configured: ["eth0"], candidates: ["eth0"], editable: true },
  rules: {
    file: "/var/lib/suricata/rules/suricata.rules",
    updatedAt: "2026-12-10T06:00:00Z",
    sources: ["et/open"],
    updater: true,
  },
  inline: { queues: [], failOpen: false, words: "" },
  ...overrides,
})

test("a healthy Suricata has nothing to say", () => {
  expect(suricataFindings(view({}), NOW)).toEqual([])
  expect(suricataFindings(view({ installed: false }), NOW)).toEqual([])
})

test("no rules, rules not loaded and old rules each offer the update", () => {
  const f = suricataFindings(
    view({
      rulesLoaded: 0,
      rules: {
        file: "",
        updater: true,
        sources: [],
        unloaded: "/var/lib/suricata/rules/suricata.rules",
        dir: "/etc/suricata/rules",
      },
    }),
    NOW,
  )
  expect(f.map((x) => x.id)).toEqual(["no-rules", "unloaded"])
  expect(f[1].detail).toContain("/etc/suricata/rules")
  const stale = suricataFindings(
    view({ rules: { file: "", updatedAt: "2026-11-20T00:00:00Z", sources: [], updater: true } }),
    NOW,
  )
  expect(stale.map((x) => x.id)).toEqual(["stale-rules"])
  expect(stale[0].title).toBe("The rules are 21 days old")
  const noUpdater = suricataFindings(
    view({ rulesLoaded: undefined, rules: { file: "", sources: [], updater: false } }),
    NOW,
  )
  expect(noUpdater[0].fix).toBeUndefined()
})

test("a missing or down interface, a queue nobody fills, a stopped engine", () => {
  const f = suricataFindings(
    view({
      active: false,
      mode: "ips",
      inlineVia: "nfqueue",
      interfaces: {
        configured: ["eth9"],
        candidates: [],
        editable: true,
        missing: ["eth9"],
        down: [],
      },
    }),
    NOW,
  )
  expect(f.map((x) => x.id)).toEqual(["stopped", "iface-missing", "no-queue"])
  expect(f[1].fix).toEqual({ kind: "capture" })
  // af-packet inline needs no queue.
  expect(suricataFindings(view({ mode: "ips", inlineVia: "af-packet" }), NOW)).toEqual([])
})

test("an environment file systemd refuses says what it means, running or not", () => {
  expect(refusedOutcome(view())).toBeUndefined()
  const stops = { path: "/etc/sysconfig/suricata", stops: true }
  expect(refusedOutcome(view({ refused: stops }))).toBe("Suricata will not start again")
  expect(refusedOutcome(view({ refused: stops, active: false }))).toBe("Suricata does not start")
  const skipped = { path: "/etc/default/suricata", stops: false }
  expect(refusedOutcome(view({ refused: skipped }))).toBe("Suricata starts without any of it")
  expect(refusedOutcome(view({ refused: skipped, active: false }))).toBe(
    "Suricata starts without any of it",
  )
  // Stopped by it: the finding says so and no Start is offered, which
  // systemd would refuse.
  const f = suricataFindings(view({ refused: stops, active: false }), NOW)
  expect(f.map((x) => [x.id, x.level])).toEqual([
    ["settings-refused", "critical"],
    ["stopped", "warning"],
  ])
  expect(f[0].title).toBe("systemd refuses /etc/sysconfig/suricata")
  expect(f[0].detail).toContain("so Suricata does not start")
  expect(f[1].fix).toBeUndefined()
  // Left out of the next start: a warning, and a stopped engine can start.
  const g = suricataFindings(view({ refused: skipped, active: false }), NOW)
  expect(g.map((x) => [x.id, x.level])).toEqual([
    ["settings-refused", "warning"],
    ["stopped", "warning"],
  ])
  expect(g[1].fix).toEqual({ kind: "start" })
})

test("eve.json refused, unreadable, huge and unrotated, and a dropping capture", () => {
  expect(suricataFindings(view({ logRefused: "outside" }), NOW)[0].id).toBe("eve-refused")
  expect(suricataFindings(view({ logError: "Suricata has not written it yet" }), NOW)[0].id).toBe(
    "eve-unread",
  )
  const huge = suricataFindings(
    view({
      log: {
        path: "/var/log/suricata/eve.json",
        size: 3 * 2 ** 30,
        partial: true,
        rotated: false,
        logrotate: false,
      },
    }),
    NOW,
  )
  expect(huge[0].id).toBe("eve-huge")
  const drops = view({
    capture: { at: "", uptimeSeconds: 1, kernelPackets: 950, kernelDrops: 50, decoderPackets: 950 },
  })
  expect(dropShare(drops)).toBe(0.05)
  expect(suricataFindings(drops, NOW)[0].title).toBe("The capture drops 5% of packets")
})

test("severities, filters and endpoints", () => {
  expect([1, 2, 3, 4].map(severityWord)).toEqual(["high", "medium", "low", "info"])
  const sigs = [
    {
      signature: "ET SCAN Potential SSH Scan",
      signatureId: 2001219,
      category: "Attempted Information Leak",
      severity: 2,
      count: 9,
    },
    { signature: "ET MALWARE JA3", signatureId: 2024897, severity: 1, count: 1 },
  ]
  expect(filterSignatures(sigs, "high", "").map((s) => s.signatureId)).toEqual([2024897])
  expect(filterSignatures(sigs, "all", "leak").map((s) => s.signatureId)).toEqual([2001219])
  expect(filterSignatures(sigs, "all", "2024").map((s) => s.signatureId)).toEqual([2024897])
  const alerts = [
    { signatureId: 1, signature: "a", severity: 2, srcIp: "203.0.113.9", destIp: "198.51.100.4" },
    { signatureId: 2, signature: "b", severity: 1, srcIp: "2001:db8::9", destIp: "198.51.100.4" },
  ]
  expect(filterEvents(alerts, 2, "all", "").length).toBe(1)
  expect(filterEvents(alerts, undefined, "medium", "").length).toBe(1)
  expect(filterEvents(alerts, undefined, "all", "2001:db8").length).toBe(1)
  expect(endpoint("203.0.113.9", 22)).toBe("203.0.113.9:22")
  expect(endpoint("2001:db8::9", 443)).toBe("[2001:db8::9]:443")
  expect(endpoint("203.0.113.9")).toBe("203.0.113.9")
  expect(signaturesOf(view({ topSignatures: sigs })).length).toBe(2)
})

test("the engine's line says the mode, the interface, the rules and their age", () => {
  expect(ruleAgeDays(view({}), NOW)).toBe(1)
  const facts = suricataFacts(
    view({ rules: { file: "", updatedAt: "2026-11-01T00:00:00Z", sources: [], updater: true } }),
    NOW,
  )
  expect(facts.map((f) => f.text)).toEqual([
    "v7.0.10",
    "IDS, watching",
    "eth0",
    "48,000 rules",
    "rules 40 days old",
  ])
  expect(facts.at(-1).tone).toBe("warning")
  expect(suricataFacts(view({ mode: "ips", inlineVia: "nfqueue" }), NOW)[1].text).toBe(
    "IPS, dropping via nfqueue",
  )
})
