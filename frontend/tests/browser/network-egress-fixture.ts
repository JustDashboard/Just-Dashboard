import { type Page } from "@playwright/test"
import { admin, mockNetwork, type Mutation } from "./network-fixture"
import type { EgressGroup, EgressView } from "../../src/lib/network/egress"

/**
 * Egress groups: one that failed over a moment ago, and one that never carried traffic.
 */

export const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

export const thresholds = {
  intervalSeconds: 10,
  timeoutMillis: 1000,
  lossPercent: 20,
  latencyMillis: 300,
  window: 5,
  failAfter: 3,
  recoverAfter: 5,
  holdSeconds: 60,
  stableSeconds: 120,
}

const history = (good: boolean, latency: number) =>
  Array.from({ length: 12 }, (_, i) => ({
    at: at(12 - i),
    latencyMillis: good ? latency + (i % 3) : undefined,
    loss: good ? 0 : 100,
    good,
  }))

export const providers: EgressGroup = {
  id: 3,
  slot: 0,
  name: "providers",
  family: "inet",
  policy: { kind: "all" },
  probes: [
    { kind: "icmp", target: "1.1.1.1" },
    { kind: "tcp", target: "9.9.9.9", port: 443 },
  ],
  thresholds,
  sticky: true,
  connections: "flush",
  failback: "automatic",
  protected: ["100.110.34.9/32"],
  enabled: true,
  automation: true,
  active: [2],
  decidedAt: at(4),
  decidedBy: "egress monitor",
  simulation: { id: "a1b2c3d4e5f6", fingerprint: "fp-providers", passedAt: at(60) },
  fingerprint: "fp-providers",
  table: 7700,
  members: [
    {
      id: 1,
      name: "provider-a",
      kind: "gateway",
      gateway: "203.0.113.1",
      device: "eth0",
      priority: 1,
      weight: 1,
      table: 7701,
      mark: "0x100/0x7f00",
      probeSource: "203.0.113.20",
      state: "down",
      since: at(4),
      proven: false,
      active: false,
      good: 0,
      bad: 9,
      last: {
        at: at(0),
        probes: [
          { kind: "icmp", target: "1.1.1.1", ok: false, error: "no answer before the timeout" },
          { kind: "tcp", target: "9.9.9.9", ok: false, error: "no answer before the timeout" },
        ],
        ok: 0,
        total: 2,
        loss: 100,
        good: false,
        why: "no probe answered",
      },
      history: history(false, 0),
    },
    {
      id: 2,
      name: "provider-b",
      kind: "gateway",
      gateway: "198.51.100.1",
      device: "eth1",
      priority: 2,
      weight: 1,
      table: 7702,
      mark: "0x200/0x7f00",
      probeSource: "198.51.100.20",
      state: "up",
      since: at(90),
      proven: true,
      active: true,
      good: 30,
      bad: 0,
      last: {
        at: at(0),
        probes: [
          { kind: "icmp", target: "1.1.1.1", ok: true, rttMillis: 18.2 },
          { kind: "tcp", target: "9.9.9.9", ok: true, rttMillis: 21.4 },
        ],
        ok: 2,
        total: 2,
        loss: 0,
        latencyMillis: 19.8,
        good: true,
      },
      history: history(true, 19),
    },
  ],
  advice: { action: "none", reason: "The decided members are the best proven members." },
  runtime: { status: "verified", route: "through eth1 via 198.51.100.1", checkedAt: at(0) },
  readiness: [
    {
      level: "ok",
      text: "Every member's device is up and each gateway is on its device's own network. Provider routing beyond this host is not visible from here.",
    },
  ],
  events: [
    {
      id: 12,
      groupId: 3,
      at: at(4),
      kind: "switch",
      action: "failover",
      outcome: "applied",
      actor: "egress monitor",
      reason: "provider-a is down (no probe answered); provider-b is the best proven member.",
      before: [1],
      after: [2],
      evidence: {
        members: [
          { id: 1, state: "down", loss: 100, ok: 0, total: 2, why: "no probe answered" },
          { id: 2, state: "up", loss: 0, ok: 2, total: 2, latencyMillis: 19.8 },
        ],
        routeBefore: "through eth0 via 203.0.113.1 (table 7700)",
        routeAfter: "through eth1 via 198.51.100.1 (table 7700)",
        connections: {
          read: 214,
          byMember: { "1": 37 },
          moved: 37,
          pinned: 0,
          flushed: 37,
          basis: "Pinned connections by their mark; others by the member's local address.",
        },
        change: "5f0c1d2e3a4b5c6d7e8f901a2b3c4d5e",
      },
    },
    {
      id: 11,
      groupId: 3,
      at: at(4.5),
      kind: "state",
      memberId: 1,
      outcome: "observed",
      actor: "egress monitor",
      reason: "provider-a is down after 3 consecutive bad samples: no probe answered.",
    },
  ],
  lastSimulation: {
    id: "a1b2c3d4e5f6",
    groupId: 3,
    fingerprint: "fp-providers",
    status: "passed",
    actor: "operator",
    startedAt: at(62),
    finishedAt: at(60),
    result: {
      phases: [
        { name: "warmup", description: "Every link clean.", start: 0, end: 5, faults: {} },
        {
          name: "failure",
          description: "provider-a drops every packet.",
          start: 6,
          end: 10,
          faults: { "1": "loss 100%" },
        },
      ],
      steps: Array.from({ length: 11 }, (_, i) => ({
        index: i,
        phase: i < 6 ? "warmup" : "failure",
        seconds: i * 10,
        members: [],
        active: i >= 8 ? [2] : [1],
        decision:
          i === 8
            ? { action: "failover", target: [2], reason: "provider-a is down (no probe answered)" }
            : { action: "none", reason: "steady" },
        switched: i === 8,
        dataPath: "reached 1.1.1.1 through the group table",
      })),
      expectations: [
        {
          name: "Fails over after a sustained failure",
          passed: true,
          detail: "Failed over at sample 3.",
        },
        {
          name: "A flapping member is not failed back to",
          passed: true,
          detail: "0 failbacks while it flapped.",
        },
      ],
      topology: ["jds1a2bh models this host with the group's own tables."],
      limits: ["Each member is modelled as a gateway on a veth link."],
      cleanup: "Every simulation namespace, with its devices and queues, was removed.",
      intervalSeconds: 10,
    },
  },
}

export const vpn: EgressGroup = {
  ...providers,
  id: 4,
  slot: 1,
  name: "vpn clients",
  policy: { kind: "selector", from: "10.8.0.0/24" },
  sticky: false,
  enabled: false,
  automation: false,
  active: [1],
  simulation: undefined,
  fingerprint: "fp-vpn",
  table: 7710,
  members: providers.members.map((m) => ({ ...m, state: "up", proven: true, active: m.id === 1 })),
  events: [],
  // Never decided: it would carry the decision it spread from, and its
  // Decisions view open on it rather than on there being none.
  decidedAt: undefined,
  decidedBy: undefined,
  lastSimulation: undefined,
  advice: undefined,
  automationBlock:
    "Enable the group before automating it: automation switches a group that carries traffic.",
}

export const view: EgressView = {
  groups: [providers, vpn],
  capacity: 6,
  persistent: true,
  monitoring: at(120),
}

const reader = { ...admin, capabilities: ["read"], user: { ...admin.user, role: "readonly" } }

export type Options = { reader?: boolean; data?: EgressView }

export async function mockGroups(page: Page, mutations: Mutation[] = [], options: Options = {}) {
  await mockNetwork(page, mutations, {
    session: options.reader ? reader : admin,
    overrides: {
      "/network/egress": options.data ?? view,
      "/network/changes/current": { available: false, owned: false, change: null },
    },
  })
}
