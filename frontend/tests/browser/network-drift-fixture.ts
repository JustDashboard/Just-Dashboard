import type { DriftReport } from "../../src/lib/network/drift"

/**
 * What differs between the saved network configuration and the server: one owned file.
 */

export const resource = "/etc/just-dashboard/network/links.batch"
export const observation = {
  id: `render:${resource}`,
  domain: "render",
  resource,
  status: "drift" as const,
  coverage: "configuration",
  owned: true,
  repairable: true,
  reason: "The owned file differs from the saved configuration.",
  expected: { sha256: "expected-render" },
  observed: { sha256: "changed-render" },
}
export const report: DriftReport = {
  checkedAt: "2026-10-08T12:00:00Z",
  finishedAt: "2026-10-08T12:00:01Z",
  status: "drift",
  consistent: true,
  savedGeneration: "saved-generation",
  canonicalGeneration: "canonical-generation",
  spec: {
    ...observation,
    id: "spec",
    domain: "spec",
    resource: "spec.json",
    status: "matching",
    reason: "Saved configuration matches its canonical generation.",
    expected: { generation: "canonical" },
    observed: { generation: "canonical" },
    repairable: false,
  },
  journal: {
    ...observation,
    id: "journal",
    domain: "journal",
    resource: "change.json",
    status: "not_required",
    reason: "No configuration change is pending.",
    expected: undefined,
    observed: undefined,
    repairable: false,
  },
  files: [observation],
  runtime: [],
  blocklists: [],
  boot: {
    status: "missing",
    unit: "just-dashboard-network.service",
    owned: true,
    repairable: true,
    reason: "The unit is not loaded.",
    execution: {
      status: "unrecorded",
      source: "systemd",
      scope: "current boot, last activation",
      bootTrigger: "unknown",
      reason: "No measured activation is available.",
      commands: [],
    },
  },
  repairPlan: {
    generation: "saved-generation",
    createdAt: "2026-10-08T12:00:01Z",
    status: "review_required",
    executable: false,
    blockers: [],
    excluded: [],
    preconditions: ["Saved generation must still match."],
    items: [
      {
        id: `repair:${observation.id}`,
        observationId: observation.id,
        domain: "render",
        resource,
        action: "regenerate_owned_file",
        reason: observation.reason,
        preconditions: ["Refuse foreign replacements."],
      },
    ],
  },
}
