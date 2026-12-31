import { type Page } from "@playwright/test"
import { json, mockNetwork } from "./network-fixture"
import type { CaptureList, CaptureRun } from "../../src/lib/network/captures"

/**
 * Packet captures: a finished one of private IPv6 traffic, read from an incident.
 */

export const id = "c".repeat(32)
export const incident = "d".repeat(32)
export const run: CaptureRun = {
  id,
  name: "Private IPv6 incident",
  status: "completed",
  createdBy: "operator",
  request: {
    interface: "ens3",
    family: "inet6",
    protocol: "udp",
    source: "2001:db8:100:200:300:400:500:600",
    destination: "2001:db8:200:300:400:500:600:700",
    port: 8443,
    packets: 20,
    seconds: 10,
    maxBytes: 65536,
    snapshotLength: 128,
    incidentRunId: incident,
  },
  createdAt: "2026-10-08T12:00:00Z",
  startedAt: "2026-10-08T12:00:01Z",
  endedAt: "2026-10-08T12:00:11Z",
  limitations: ["Provider paths and traffic in other namespaces remain unknown."],
  result: {
    checkedAt: "2026-10-08T12:00:11Z",
    packets: 3,
    bytes: 412,
    linkType: 1,
    sha256: "a".repeat(64),
    stopReason: "time_limit",
    partialPacket: true,
    cleanup: { termSent: false, killSent: false, exitCode: 124 },
    interfaceIndex: 2,
    identityVerified: true,
    artifactAvailable: true,
  },
}
export const collection = (current: CaptureRun): CaptureList => ({
  runs: [current],
  maxRunning: 2,
  maxRetained: 32,
  retentionHours: 24,
  maxArtifactBytes: 2097152,
})
export async function mockCaptures(
  page: Page,
  current: () => CaptureRun = () => run,
  others: CaptureRun[] = [],
) {
  await mockNetwork(page)
  await page.route("**/api/v1/network/captures/", (route) =>
    json(route, { ...collection(current()), runs: [current(), ...others] }),
  )
  for (const other of others)
    await page.route(`**/api/v1/network/captures/${other.id}`, (route) => json(route, other))
  await page.route(`**/api/v1/network/captures/${id}`, (route) => json(route, current()))
  await page.route("**/api/v1/network/captures/interfaces", (route) =>
    json(route, [{ name: "ens3", index: 2, up: true }]),
  )
  await page.route("**/api/v1/network/diagnostics/", (route) =>
    json(route, [{ id: incident, name: "Related private path" }]),
  )
  await page.route(`**/api/v1/network/diagnostics/${incident}`, (route) =>
    json(route, { id: incident, name: "Related private path", startedAt: "2026-10-08T11:59:00Z" }),
  )
}
