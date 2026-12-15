import { expect, test } from "bun:test"
import {
  decisionGone,
  releaseEach,
  releaseWords,
  blocklistLine,
  crowdsecFacts,
  crowdsecFindings,
  detections,
  filterDecisions,
  originGroup,
  originWords,
  scopeWord,
  untilWords,
} from "./crowdsec-model"

const view = (overrides) => ({
  installed: true,
  active: true,
  decisions: [],
  alerts: [],
  bouncers: [],
  enforcement: { state: "enforcing", bouncers: [], summary: "", enforcedBy: [] },
  ...overrides,
})

const decision = (id, overrides) => ({
  id,
  origin: "crowdsec",
  scenario: "crowdsecurity/ssh-bf",
  scope: "Ip",
  value: `203.0.113.${id}`,
  type: "ban",
  duration: "3h",
  alertId: id,
  ...overrides,
})

test("a healthy engine has nothing to say", () => {
  expect(crowdsecFindings(view({}))).toEqual([])
  expect(crowdsecFindings(view({ installed: false }))).toEqual([])
})

test("a stopped engine says so first and nothing else it cannot know", () => {
  const f = crowdsecFindings(
    view({ active: false, enforcement: { state: "stopped", bouncers: [] } }),
  )
  expect(f.map((x) => x.id)).toEqual(["stopped"])
  expect(f[0].fix).toEqual({ kind: "start" })
})

test("the reader's own address in a decision comes before everything", () => {
  const f = crowdsecFindings(
    view({
      decisions: [decision(7, { value: "192.0.2.7" })],
      yours: [7],
      lapi: { reachable: false },
    }),
  )
  expect(f.map((x) => x.id)).toEqual(["yours", "lapi"])
  expect(f[0].fix).toEqual({ kind: "release", ids: [7] })
  expect(f[0].detail).toContain("192.0.2.7")
})

test("each enforcement verdict is a finding with its fix, or none where it protects", () => {
  const of = (state, bouncers = []) =>
    crowdsecFindings(view({ enforcement: { state, summary: "why", bouncers } }))
  expect(of("enforcing")).toEqual([])
  expect(of("unverified")).toEqual([])
  expect(of("unenforced")[0].fix).toEqual({ kind: "install", pkg: "crowdsec-firewall-bouncer" })
  expect(of("partial")[0].level).toBe("warning")
  const stale = of("stale", [{ kind: "firewall", unit: "crowdsec-firewall-bouncer" }])
  expect(stale[0].fix).toEqual({ kind: "restart", unit: "crowdsec-firewall-bouncer" })
  expect(stale[0].detail).toBe("why")
  expect(of("degraded", [{ kind: "proxy" }])[0].fix).toBeUndefined()
})

test("logs nothing reads, a missing parser, a missing firewall tool and old hub items", () => {
  const f = crowdsecFindings(
    view({
      logGaps: [
        {
          service: "nginx",
          log: "/var/log/nginx/access.log",
          collection: "crowdsecurity/nginx",
          problem: "unread",
        },
        {
          service: "sshd",
          log: "/var/log/auth.log",
          collection: "crowdsecurity/sshd",
          problem: "unparsed",
        },
      ],
      firewallMode: {
        config: "/etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml",
        mode: "nftables",
        missing: "nft",
      },
      hub: {
        collections: [],
        scenarios: 0,
        parsers: 0,
        attention: [
          { kind: "collection", name: "crowdsecurity/linux", status: "outdated" },
          { kind: "parser", name: "me/edited", status: "tainted" },
        ],
      },
    }),
  )
  expect(f.map((x) => x.id)).toEqual(["firewall-mode", "log-nginx", "log-sshd", "hub"])
  expect(f[0].fix).toEqual({ kind: "install", pkg: "nftables" })
  expect(f[1].fix).toEqual({ kind: "read-log", service: "nginx", label: "Read" })
  expect(f[2].fix).toEqual({ kind: "read-log", service: "sshd", label: "Install" })
  expect(f[3].title).toBe("1 hub item is out of date")
})

test("origins read as words and group for the filter", () => {
  expect(originWords("crowdsec")).toBe("this server")
  expect(originWords("cscli")).toBe("by hand")
  expect(originWords("CAPI")).toBe("community")
  expect(originWords("lists:firehol_l1")).toBe("list firehol_l1")
  expect(originGroup("CAPI")).toBe("lists")
  expect(originGroup("cscli-import")).toBe("manual")
  expect(originGroup("crowdsec")).toBe("here")
  expect(scopeWord("Ip")).toBeUndefined()
  expect(scopeWord("AS")).toBe("network")
})

test("the filter keeps the order and searches value, scenario, country and network", () => {
  const list = [
    decision(3),
    decision(2, { origin: "cscli", scenario: "manual 'ban' from 'localhost'", country: "NL" }),
    decision(1, {
      origin: "lists:firehol_l1",
      value: "198.51.100.0/24",
      scope: "Range",
      as: "EXAMPLE-NET",
    }),
  ]
  expect(filterDecisions(list, "all", "").map((d) => d.id)).toEqual([3, 2, 1])
  expect(filterDecisions(list, "manual", "").map((d) => d.id)).toEqual([2])
  expect(filterDecisions(list, "all", "nl").map((d) => d.id)).toEqual([2])
  expect(filterDecisions(list, "all", "example").map((d) => d.id)).toEqual([1])
  expect(filterDecisions(list, "here", "198.51").map((d) => d.id)).toEqual([])
})

test("bans by hand are not detections", () => {
  const alerts = [
    { id: 1, scenario: "crowdsecurity/ssh-bf" },
    { id: 2, scenario: "manual 'ban' from 'localhost'" },
    { id: 3, scenario: "x", manual: true },
  ]
  expect(detections(alerts).map((a) => a.id)).toEqual([1])
})

test("the community and the lists are one line, or none", () => {
  expect(blocklistLine(view({}))).toBeUndefined()
  expect(
    blocklistLine(
      view({ counts: { local: 3, manual: 0, community: 0, lists: 0, other: 0, listNames: [] } }),
    ),
  ).toBeUndefined()
  expect(
    blocklistLine(
      view({
        counts: {
          local: 3,
          manual: 0,
          community: 15002,
          lists: 900,
          other: 0,
          listNames: ["firehol_l1"],
        },
      }),
    ),
  ).toBe(
    "Also in force and not listed: 15,002 from the community blocklist and 900 from firehol_l1.",
  )
})

test("the engine's line names the version, the local API and the console", () => {
  const facts = crowdsecFacts(
    view({
      version: "1.6.4",
      lapi: { url: "http://127.0.0.1:8080", reachable: true },
      console: { registered: true, enrolledKnown: true, enrolled: false },
    }),
  )
  expect(facts.map((f) => f.text)).toEqual([
    "v1.6.4",
    "127.0.0.1:8080",
    "not enrolled in the console",
  ])
  expect(crowdsecFacts(view({ console: { registered: false } }))[0].text).toBe(
    "offline: no community blocklist",
  )
})

test("a release that found the decision gone is said, not failed", () => {
  expect(decisionGone({ code: "decision_gone", status: 409 })).toBe(true)
  expect(decisionGone({ code: "not_found" })).toBe(false)
  expect(decisionGone(new Error("x"))).toBe(false)
  expect(decisionGone(undefined)).toBe(false)
  expect(releaseWords("198.51.100.4", 1, 0)).toBe("198.51.100.4 released")
  expect(releaseWords("198.51.100.4", 0, 1)).toBe("198.51.100.4 was no longer banned")
  expect(releaseWords("198.51.100.4", 1, 2)).toBe(
    "198.51.100.4 released; 2 decisions were already gone",
  )
})

test("a release goes on past a refusal and counts what was released and gone", async () => {
  const answers = {
    1: null,
    2: { code: "decision_gone", status: 409 },
    3: { code: "forbidden", status: 403 },
    4: null,
  }
  const asked = []
  const got = await releaseEach([1, 2, 3, 4], async (id) => {
    asked.push(id)
    if (answers[id]) throw answers[id]
  })
  expect(asked).toEqual([1, 2, 3, 4])
  expect(got.released).toBe(2)
  expect(got.gone).toBe(1)
  expect(got.error).toEqual({ code: "forbidden", status: 403 })
  expect(await releaseEach([7], async () => {})).toEqual({ released: 1, gone: 0, error: undefined })
})

test("a decision's end reads in its largest unit, so the column never widens with the clock", () => {
  const at = (seconds) => new Date(Date.now() + seconds * 1000).toISOString()
  expect(untilWords(at(3 * 3600 + 12 * 60 + 30))).toBe("in 3h")
  expect(untilWords(at(39 * 60 + 58.5))).toBe("in 39m")
  expect(untilWords(at((364 * 24 + 23) * 3600 + 30))).toBe("in 364d")
  expect(untilWords(at(10))).toBe("just now")
  expect(untilWords(at(-(5 * 60 + 30)))).toBe("5m ago")
  expect(untilWords(undefined)).toBe("—")
  expect(untilWords("not a time")).toBe("—")
})
