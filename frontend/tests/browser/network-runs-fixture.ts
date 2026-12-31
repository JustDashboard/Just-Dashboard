import { type Page } from "@playwright/test"
import type { DiagnosticComparison, DiagnosticRun } from "../../src/lib/network/diagnostics"
import { admin, json, mockNetwork } from "./network-fixture"

/**
 * Saved diagnostic runs, with the policy that keeps them.
 */

export const now = "2026-10-08T12:00:00Z"
export function run(id = "baseline", overrides: Partial<DiagnosticRun> = {}): DiagnosticRun {
  return {
    id,
    name: "IPv6 DNS baseline",
    request: { tool: "dns", target: "example.test", record: "AAAA" },
    scope: {
      vantage: "dashboard_host",
      target: "example.test",
      family: "resolved_at_execution",
      protocol: "resolver_selected",
      limitations: [
        "This host observation does not establish inbound or provider-policy reachability.",
      ],
    },
    status: "completed",
    outcome: "completed",
    outcomeSource: "tool_result",
    createdAt: now,
    startedAt: now,
    endedAt: now,
    updatedAt: now,
    createdBy: "operator",
    jobId: `job-${id}`,
    stages: [
      { id: "validation", status: "completed", startedAt: now, endedAt: now, outcome: "validated" },
      { id: "probe", status: "completed", startedAt: now, endedAt: now, outcome: "completed" },
      { id: "recording", status: "completed", startedAt: now, endedAt: now, outcome: "saved" },
    ],
    hasResult: true,
    resultTruncated: false,
    result: {
      tool: "dns",
      target: "example.test",
      ok: true,
      records: ["2001:db8::1"],
      output: "retained raw tool output",
      duration: "2ms",
    },
    ...overrides,
  }
}

export async function mockRuns(page: Page, records: DiagnosticRun[] = [run()], session = admin) {
  await mockNetwork(page, [], { session })
  const state = {
    runs: new Map(records.map((record) => [record.id, structuredClone(record)])),
    calls: [] as { method: string; path: string; query: URLSearchParams; body: unknown }[],
    failCreate: 0,
    failSave: 0,
    failPolicy: 0,
    failRead: "",
    hold: false,
    release: () => {},
    next: 0,
    policy: { maxRuns: 100, maxAgeHours: 168 },
  }
  const held = new Promise<void>((resolve) => (state.release = resolve))
  await page.route("**/api/v1/network/diagnostics/**", async (route) => {
    if (state.hold) await held
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace("/api/v1/network/diagnostics", "")
    const method = request.method()
    const body = request.postData() ? request.postDataJSON() : undefined
    state.calls.push({ method, path, query: url.searchParams, body })
    const fail = (status: number) =>
      json(
        route,
        {
          error: {
            code: "diagnostic_conflict",
            message: "The diagnostic request could not be saved. Try again.",
          },
        },
        status,
      )
    if (path === "/policy") {
      if (method === "GET") return json(route, state.policy)
      if (state.failPolicy) {
        const status = state.failPolicy
        state.failPolicy = 0
        return fail(status)
      }
      state.policy = body
      return json(route, state.policy)
    }
    if (path === "/compare") {
      const comparison: DiagnosticComparison = {
        beforeId: url.searchParams.get("before")!,
        afterId: url.searchParams.get("after")!,
        request: records[0]?.request ?? run().request,
        status: { before: "completed", after: "completed" },
        outcome: { before: "completed", after: "completed" },
        duration: { before: "2ms", after: "5ms" },
        durationDeltaMs: 3,
        records: {
          added: ["2001:db8::2"],
          removed: ["2001:db8::1"],
          unchanged: 0,
          truncated: false,
        },
        output: { added: ["new answer"], removed: ["old answer"], unchanged: 0, truncated: false },
        partial: false,
        limitations: ["Line order and duplicate counts are ignored."],
      }
      return json(route, comparison)
    }
    if (path === "/") {
      if (method === "GET" && state.failRead === "list")
        return json(
          route,
          {
            error: {
              code: "diagnostics_unavailable",
              message: "Recording is unavailable",
              retryable: true,
            },
          },
          503,
        )
      if (method === "GET")
        return json(
          route,
          [...state.runs.values()].reverse().map((record) => ({ ...record, result: undefined })),
        )
      if (state.failCreate) {
        const status = state.failCreate
        state.failCreate = 0
        return fail(status)
      }
      const record = run(`created-${++state.next}`, {
        name: body.name,
        request: body.request,
        status: "queued",
        outcome: undefined,
        outcomeSource: undefined,
        startedAt: undefined,
        endedAt: undefined,
        hasResult: false,
        result: undefined,
        stages: [
          { id: "validation", status: "completed", endedAt: now },
          { id: "probe", status: "queued" },
          { id: "recording", status: "queued" },
        ],
      })
      state.runs.set(record.id, record)
      return json(route, record, 202)
    }
    const [id, verb] = path.slice(1).split("/")
    const record = state.runs.get(id)
    if (!record) return json(route, { error: { code: "not_found", message: "Run not found" } }, 404)
    if (method === "GET") {
      if (id === state.failRead)
        return json(
          route,
          {
            error: {
              code: "diagnostics_unavailable",
              message: "Recording is unavailable",
              retryable: true,
            },
          },
          503,
        )
      if (verb === "history")
        return json(route, {
          request: record.request,
          limitations: ["Only runs still inside the retention policy are listed."],
          points: [...state.runs.values()]
            .filter((other) => JSON.stringify(other.request) === JSON.stringify(record.request))
            .map((other) => ({
              id: other.id,
              name: other.name,
              createdAt: other.createdAt,
              status: other.status,
              outcome: other.outcome,
              metrics: other.result?.metrics ?? [],
            })),
        })
      return json(route, verb === "export" ? { version: 1, run: record } : record)
    }
    if (method === "PATCH") {
      if (state.failSave) {
        const status = state.failSave
        state.failSave = 0
        return fail(status)
      }
      record.name = body.name
      return json(route, record)
    }
    if (method === "DELETE") {
      state.runs.delete(id)
      return route.fulfill({ status: 204 })
    }
    if (verb === "cancel") {
      record.status = "cancelling"
      record.endedAt = undefined
      return json(route, record, 202)
    }
    if (verb === "rerun") {
      const next = run(`rerun-${++state.next}`, {
        name: record.name,
        request: record.request,
        rerunOf: record.id,
        createdAt: "2026-10-08T12:05:00Z",
        result: { ...record.result!, records: ["2001:db8::2"], duration: "5ms" },
      })
      state.runs.set(next.id, next)
      return json(route, next, 202)
    }
    return fail(400)
  })
  return state
}
