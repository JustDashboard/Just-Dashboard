import { describe, expect, test } from "bun:test"
import { volumeBackup } from "./volume-backup"

const covered = {
  protected: true,
  lastBackupAt: "2026-10-01T03:00:00Z",
  coveredBy: [
    {
      jobId: 7,
      runId: 41,
      enabled: true,
      state: "backed_up",
      lastBackupAt: "2026-10-01T03:00:00Z",
    },
  ],
}
const policy = (fields) => ({
  resourceId: "7",
  required: true,
  status: "present",
  lastRunId: 41,
  fresh: true,
  ...fields,
})

describe("volumeBackup", () => {
  test("says nothing for a volume no job copies, or before the coverage has loaded", () => {
    expect(volumeBackup(undefined, [])).toBeUndefined()
    expect(volumeBackup({ ...covered, protected: false, coveredBy: [] }, [])).toBeUndefined()
  })

  test("a volume kept where no backup here reaches says so, with why on hover", () => {
    const share = { protected: false, coveredBy: [], elsewhere: "share" }
    expect(volumeBackup(share, [])).toMatchObject({ tone: "notice", word: "Not backed up here" })
    expect(volumeBackup(share, []).why).toContain("network share")
    expect(volumeBackup({ ...share, elsewhere: "memory" }, []).word).toBe("Nothing to back up")
  })

  test("without a declared policy it reads the last run's time", () => {
    expect(volumeBackup(covered, undefined)).toEqual({
      tone: "running",
      word: "Backed up",
      at: covered.lastBackupAt,
    })
    expect(
      volumeBackup(
        { ...covered, coveredBy: [{ jobId: 7, enabled: true, state: "configured" }] },
        [],
      ),
    ).toEqual({
      tone: "warning",
      word: "Backup configured",
    })
  })

  test("a declared policy that covers the volume says when its last run failed or went stale", () => {
    expect(volumeBackup(covered, [policy({ lastStatus: "failed" })])?.tone).toBe("danger")
    expect(volumeBackup(covered, [policy({ lastStatus: "success", fresh: false })])?.tone).toBe(
      "warning",
    )
    expect(volumeBackup(covered, [policy({ lastStatus: "success" })])?.tone).toBe("running")
    expect(volumeBackup(covered, [policy({ lastStatus: "never run" })])?.word).toBe(
      "Never backed up",
    )
  })

  test("the latest policy verdict cannot be borrowed from another archive", () => {
    for (const fresh of [false, true]) {
      for (const lastRunId of [42, undefined]) {
        expect(
          volumeBackup(covered, [policy({ lastStatus: "success", lastRunId, fresh })]),
        ).toEqual({
          tone: "warning",
          word: "Latest backup unconfirmed for this volume",
          at: covered.lastBackupAt,
        })
      }
    }
  })

  test("a policy's time comes from its own matching archive", () => {
    const other = {
      jobId: 9,
      runId: 41,
      enabled: true,
      state: "backed_up",
      lastBackupAt: "2026-09-26T10:00:00Z",
    }
    const resource = { ...covered, coveredBy: [...covered.coveredBy, other] }
    expect(
      volumeBackup(resource, [policy({ resourceId: "9", lastStatus: "success", fresh: false })])
        ?.at,
    ).toBe(other.lastBackupAt)
    expect(
      volumeBackup(resource, [policy({ resourceId: "9", lastStatus: "failed" })])?.at,
    ).toBeUndefined()
  })

  test("a policy for some other job, or a disabled one, does not speak for the volume", () => {
    expect(volumeBackup(covered, [policy({ resourceId: "9", lastStatus: "failed" })])?.tone).toBe(
      "running",
    )
    const paused = { ...covered, coveredBy: [{ jobId: 7, enabled: false }] }
    expect(volumeBackup(paused, [policy({ lastStatus: "failed" })])).toBeUndefined()
  })
})
