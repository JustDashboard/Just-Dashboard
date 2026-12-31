import { test, expect } from "bun:test"
import { checklist, recommendations, recoverySummary } from "./checklist"

const earlier = "2026-12-01T00:00:00Z"
const copy = {
  jobId: 2,
  jobName: "Nightly",
  enabled: true,
  state: "backed_up",
  lastBackupAt: earlier,
  runId: 5,
}
const dashboard = {
  kind: "dashboard",
  id: "dashboard",
  name: "Settings",
  protected: true,
  coveredBy: [copy],
}
const status = (checks, title) => checks.find((r) => r.title === title).status

test("partial results count unknown checks separately from findings and failed sources", () => {
  const rows = ["Urgent", "Review", "Checked", "Unknown", "Unknown"].map((status) => ({ status }))
  expect(recoverySummary(rows, 1)).toEqual({
    state: "Urgent",
    partial: true,
    needsAttention: 2,
    unknown: 2,
  })
  expect(recoverySummary([{ status: "Unknown" }], 0)).toEqual({
    state: "Unknown",
    partial: true,
    needsAttention: 0,
    unknown: 1,
  })
})

test("a retained successful check does not hide a failed refresh", () => {
  const retained = [{ status: "Checked" }]
  expect(recoverySummary(retained, 1)).toEqual({
    state: "Unknown",
    partial: true,
    needsAttention: 0,
    unknown: 0,
  })
  expect(recoverySummary(retained, 0)).toEqual({
    state: "Checked",
    partial: false,
    needsAttention: 0,
    unknown: 0,
  })
})

test("unknown inventory, a partial discovery or a manual copy never produces an all-clear", () => {
  expect(checklist({}).every((r) => r.status === "Unknown")).toBe(true)
  const partial = checklist({
    report: { resources: [dashboard], unavailable: { docker: "offline" } },
  })
  expect(status(partial, "Scheduled coverage")).toBe("Unknown")
  const checks = checklist({
    report: { resources: [{ ...dashboard, coveredBy: [{ ...copy, manual: true }] }] },
  })
  expect(status(checks, "Dashboard data")).toBe("Urgent")
  expect(status(checks, "Restore tests")).toBe("Unknown")
})

test("only current evidence counts and every failed check leads to its own remedy", () => {
  const checks = checklist({
    report: { resources: [dashboard, { elsewhere: true }] },
    key: { exists: true, encryptedArchives: 1 },
    update: { databaseCopyError: "no space" },
  })
  expect(status(checks, "Scheduled coverage")).toBe("Checked")
  expect(status(checks, "Remote destination")).toBe("Review")
  expect(status(checks, "Backup key export")).toBe("Review")
  expect(status(checks, "Pre-update database copy")).toBe("Review")
  expect(checks.find((r) => r.title === "Restore tests")).toMatchObject({
    status: "Review",
    href: "/backups/2?run=5",
  })
  const failure = checklist({
    report: {
      resources: [
        { ...dashboard, protected: false, coveredBy: [{ ...copy, state: "restore_failed" }] },
      ],
    },
  })
  expect(status(failure, "Restore tests")).toBe("Urgent")
})

test("the chosen archive's test, remote target and key export are independent", () => {
  const checks = checklist({
    report: {
      resources: [
        {
          ...dashboard,
          coveredBy: [{ ...copy, state: "verified", restoreVerified: true, remoteTarget: true }],
        },
      ],
    },
    key: { exists: true, encryptedArchives: 2, exportedAt: earlier },
  })
  expect(checks.every((r) => r.status === "Checked")).toBe(true)
  expect(checks.find((r) => r.title === "Backup key export").evidence).toContain("Confirm")
})

test("a remote target needs a current, unfiltered scheduled copy", () => {
  for (const change of [
    { manual: true },
    { enabled: false },
    { state: "filtered" },
    { state: "overdue" },
    { remoteTarget: false },
  ]) {
    const checks = checklist({
      report: {
        resources: [{ ...dashboard, coveredBy: [{ ...copy, remoteTarget: true, ...change }] }],
      },
    })
    expect(status(checks, "Remote destination")).toBe("Review")
    if (change.state === "filtered")
      expect(checks.find((r) => r.title === "Dashboard data").evidence).toContain(
        "database snapshots",
      )
  }
})

test("firing host rules are prioritized, muted ones visible and quiet ones omitted", () => {
  const advice = recommendations(
    { backupScheduler: { ok: false, code: "reload_failed" } },
    {
      subjects: [
        { kind: "memory_high", state: "quiet" },
        { kind: "container_down", label: "Web", state: "firing", muted: true, detail: "Stopped" },
        { kind: "disk_filling", label: "Data", state: "firing", detail: "99%" },
      ],
    },
  )
  expect(advice).toHaveLength(3)
  expect(advice[0]).toMatchObject({ status: "Urgent", title: "Free disk space" })
  expect(advice.find((a) => a.href === "/backups")).toBeDefined()
  expect(advice[2].evidence).toContain("muted")
})

test("lost alert readings are unknown even when the last pass was firing", () => {
  const rows = recommendations(undefined, {
    rules: [
      { id: 1, enabled: true, kind: "cpu_high", unjudged: "Metrics disabled." },
      { id: 2, enabled: true, kind: "disk_filling", unjudged: "Disk unavailable." },
      { id: 3, enabled: false, kind: "memory_high", unjudged: "Disabled." },
    ],
    subjects: [
      { ruleId: 2, label: "Home", state: "firing", kind: "disk_filling", detail: "98% full" },
    ],
  })
  expect(rows).toHaveLength(2)
  expect(rows.every((row) => row.status === "Unknown")).toBe(true)
  expect(rows[0].evidence).toBe("Metrics disabled.")
  expect(rows[1].evidence).toContain("Last known alert for Home")
})

test("an unconfirmed remote account leads to its job for a manual check", () => {
  const checks = checklist({
    report: { resources: [{ ...dashboard, coveredBy: [{ ...copy, remoteUnconfirmed: true }] }] },
  })
  expect(checks.find((r) => r.title === "Remote destination")).toMatchObject({
    status: "Unknown",
    href: "/backups/2",
  })
})

test("restore checks count each current archive once and include secondary destinations", () => {
  const local = { ...copy, state: "verified", restoreVerified: true }
  const remote = { ...copy, jobId: 7, runId: 12, jobName: "Off site", remoteTarget: true }
  const restore = (changes) =>
    checklist({
      report: {
        resources: [
          { ...dashboard, coveredBy: [local, { ...remote, ...changes }] },
          { ...dashboard, id: "files", kind: "volume", coveredBy: [local] },
        ],
      },
    }).find((row) => row.title === "Restore tests")
  expect(restore({})).toMatchObject({ status: "Review", href: "/backups/7?run=12" })
  expect(restore({}).evidence).toContain("1 of 2")
  for (const state of ["restore_failed", "failed"]) {
    const row = restore({ state, restoreFailed: true })
    expect(row).toMatchObject({ status: "Urgent", href: "/backups/7?run=12" })
    expect(row.evidence).toContain("Off site")
  }
  expect(restore({ state: "verified", restoreVerified: true }).status).toBe("Checked")
  expect(restore({ state: "paused", enabled: false, restoreFailed: true }).status).toBe("Checked")
})
