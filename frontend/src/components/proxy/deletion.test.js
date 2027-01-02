import { expect, test } from "bun:test"
import { certificateRemoval } from "./certificate-removal"
import {
  certificateReview,
  checkCertificates,
  deleteLineages,
  deletePair,
  deletionIdentity,
  dependencies,
  reviewedCertificate,
  stillReviewed,
} from "./deletion"

const file = {
  name: "staging",
  path: "/etc/nginx/jd-auth/staging",
  users: ["operator", "reader"],
  usedBy: ["z.example", "a.example"],
}
const cert = {
  source: "imported",
  name: "app",
  path: "/etc/ssl/just-dashboard/app/fullchain.pem",
  fingerprint: "old",
  usedBy: ["z.example", "a.example"],
  usedByStreams: ["mail", "sql"],
}

test("a forced delete is reviewed for specific sites and streams irrespective of order", () => {
  for (const row of [file, cert]) {
    const key = dependencies(row)
    expect(dependencies({ ...row, usedBy: ["a.example", "z.example"] })).toBe(key)
    expect(row.usedBy).toEqual(["z.example", "a.example"])
    expect(dependencies({ ...row, usedBy: ["a.example", "b.example"] })).not.toBe(key)
    expect(dependencies({ ...row, usedBy: [] })).not.toBe(key)
  }
  expect(dependencies({ ...cert, usedByStreams: ["sql", "mail"] })).toBe(dependencies(cert))
  expect(dependencies({ ...cert, usedByStreams: ["sql", "git"] })).not.toBe(dependencies(cert))
})

test("a replacement needs a new review even at the same path", () => {
  expect(deletionIdentity({ ...file, users: ["reader", "operator"] })).toBe(deletionIdentity(file))
  expect(deletionIdentity({ ...file, users: ["guest"] })).not.toBe(deletionIdentity(file))
  for (const change of [{ source: "certbot" }, { fingerprint: "new" }, { path: "/new" }]) {
    expect(deletionIdentity({ ...cert, ...change })).not.toBe(deletionIdentity(cert))
  }
})

test("the leaf on the Renewal tab must agree with the inventory on source, path and fingerprint", () => {
  const lineage = { name: cert.name, certPath: cert.path, fingerprint: cert.fingerprint }
  const current = { ...cert, source: "certbot" }
  expect(reviewedCertificate(lineage, [cert, current])).toBe(current)
  expect(reviewedCertificate(lineage, [cert])).toBeUndefined()
  for (const change of [{ path: "/new" }, { fingerprint: "replacement" }, { error: "bad leaf" }]) {
    expect(reviewedCertificate(lineage, [{ ...current, ...change }])).toBeUndefined()
  }
  expect(reviewedCertificate({ ...lineage, fingerprint: undefined }, [current])).toBeUndefined()
})

test("one new dependency, missing leaf or same-name replacement stops the whole reviewed batch", () => {
  const other = { ...cert, name: "other", path: "/other.pem", fingerprint: "other" }
  const batch = [cert, other]
  expect(stillReviewed(batch, [other, { ...cert, usedBy: ["a.example", "z.example"] }])).toBe(true)
  expect(stillReviewed(batch, [cert])).toBe(false)
  expect(stillReviewed([], [cert])).toBe(false)
  for (const change of [
    { usedBy: ["new"] },
    { usedByStreams: ["mail", "git"] },
    { fingerprint: "new" },
    { error: "unreadable" },
  ]) {
    expect(stillReviewed(batch, [cert, { ...other, ...change }])).toBe(false)
  }
  expect(() => certificateReview({ ...cert, fingerprint: "" })).toThrow()
})

test("every cleanup attempt checks directly and sends the reviewed identity with each mutation", async () => {
  const real = globalThis.fetch
  const { signal } = new AbortController()
  const second = { ...cert, source: "certbot", path: "/certbot/fullchain.pem" }
  const caddy = { ...cert, source: "caddy", path: "/caddy/cert.crt" }
  const selected = [cert, second, caddy]
  let current = selected
  let refreshes = 0
  const calls = []
  globalThis.fetch = async (url, opts) => {
    calls.push([opts.method, String(url), opts.body && JSON.parse(opts.body)])
    return Response.json(current)
  }
  try {
    await checkCertificates(selected, () => refreshes++, signal)
    await deletePair(cert, false, signal)
    await deletePair(caddy, false, signal)
    await deleteLineages([second], false, signal)
    current = [{ ...cert, fingerprint: "replacement" }]
    await expect(checkCertificates([cert], () => refreshes++, signal)).rejects.toThrow("changed")
    expect(refreshes).toBe(1)
    expect(calls.map(([method]) => method)).toEqual(["GET", "DELETE", "DELETE", "POST", "GET"])
    expect(calls[1][2]).toEqual({ expect: certificateReview(cert) })
    expect(calls[2][2]).toEqual({ path: caddy.path, expect: certificateReview(caddy) })
    expect(calls[3][2]).toEqual({
      names: [second.name],
      force: false,
      expect: [certificateReview(second)],
    })
  } finally {
    globalThis.fetch = real
  }
})

test("revoke waits for a verified inventory and every press rechecks the reviewed leaf and users", async () => {
  const real = globalThis.fetch
  const lineage = { ...cert, source: "certbot" }
  const { signal } = new AbortController()
  const jobs = []
  const question = certificateRemoval(lineage, "revoke", signal, (job) => jobs.push(job))
  let refreshes = 0
  const now = { data: [lineage], loading: false, refresh: () => refreshes++ }
  const calls = []
  let current = lineage
  globalThis.fetch = async (url, opts) => {
    calls.push([opts.method, String(url), opts.body && JSON.parse(opts.body)])
    return Response.json(opts.method === "GET" ? [current] : { id: "revoking" })
  }
  try {
    for (const change of [
      { loading: true },
      { error: new Error("unavailable") },
      { data: [] },
      { data: [{ ...lineage, fingerprint: "replacement" }] },
    ]) {
      const delayed = question({ ...now, ...change })
      expect(delayed.held).toBe(true)
      await expect(delayed.action("")).rejects.toThrow("Review")
    }
    expect(calls).toEqual([])
    const approved = question(now)
    expect(approved.held).toBe(false)
    current = { ...lineage, usedByStreams: ["mail", "git"] }
    await expect(approved.action("")).rejects.toThrow("changed")
    const updated = question({ ...now, data: [current] })
    expect(updated.comesTo).not.toBe(approved.comesTo)
    current = { ...current, fingerprint: "replacement" }
    await expect(updated.action("")).rejects.toThrow("changed")
    expect(refreshes).toBe(2)
    expect(jobs).toEqual([])
    current = lineage
    await approved.action("")
    expect(calls.map(([method]) => method)).toEqual(["GET", "GET", "GET", "POST"])
    expect(calls[3][1]).toEndWith("/certificates/revoke")
    expect(calls[3][2]).toEqual({ name: lineage.name, expect: certificateReview(lineage) })
    expect(jobs).toEqual([{ id: "revoking" }])
  } finally {
    globalThis.fetch = real
  }
})
