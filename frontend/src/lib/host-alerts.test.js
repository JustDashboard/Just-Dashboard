import { describe, expect, test } from "bun:test"
import {
  HOST_ALERT_DEFAULTS,
  HOST_ALERT_KINDS,
  cadenceWords,
  describeHostAlert,
  heartbeatStatus,
  hostAlertCounts,
  hostAlertDraft,
  hostAlertFact,
  hostAlertFields,
  hostAlertHref,
  minutesWords,
  readsMetrics,
} from "./host-alerts"

describe("host alerts", () => {
  test("each kind says what it watches for, from its defaults when nothing is given", () => {
    expect(describeHostAlert("cpu_high", {})).toBe("averages 90% or more over 10 min")
    expect(describeHostAlert("memory_high", { threshold: 85 })).toBe(
      "averages 85% or more over 5 min",
    )
    expect(describeHostAlert("disk_filling", { threshold: 80 })).toBe(
      "a filesystem reaches 80% of its space or inodes",
    )
    expect(describeHostAlert("container_down", { minutes: 120 })).toBe(
      "exits, keeps restarting or turns unhealthy for 2 h",
    )
    expect(describeHostAlert("backup_failed", {})).toBe("the latest run of a backup job fails")
    expect(describeHostAlert("image_vulnerable", {})).toBe(
      "a live release's image has a fixable vulnerability and a newer base to rebuild on",
    )
    expect(hostAlertFields("image_vulnerable")).toEqual({ threshold: false, minutes: false })
    expect(describeHostAlert("tunnel_down", {})).toBe(
      "holds no connection to Cloudflare's edge for 2 min",
    )
    expect(describeHostAlert("account_changed", {})).toBe(
      "a new account, SSH key or root-reaching sudo rule appears, or root signs in",
    )
    expect(hostAlertFields("account_changed")).toEqual({ threshold: false, minutes: false })
    for (const kind of HOST_ALERT_KINDS) expect(HOST_ALERT_DEFAULTS[kind]).toBeDefined()
  })

  test("subjects lead to their notification destinations and never supply an arbitrary path", () => {
    for (const [kind, subject, destination] of [
      ["cpu_high", "cpu", "/metrics"],
      ["memory_high", "memory", "/metrics"],
      ["disk_filling", "/srv", "/metrics"],
      ["container_down", "shop-api_1", "/docker/containers/shop-api_1"],
      ["container_down", "../", "/docker"],
      ["container_down", "test", "/docker"],
      ["backup_failed", "job:12", "/backups/12"],
      ["backup_failed", "job:3?bad", "/backups"],
      ["image_vulnerable", "env:21:4", "/deploy/21#vulnerabilities"],
      ["image_vulnerable", "env:21:", "/deploy"],
      ["tunnel_down", "cloudflared", "/proxy/tunnel"],
      ["account_changed", "ubuntu", "/system-users"],
    ]) {
      expect(hostAlertHref({ kind, subject })).toBe(destination)
    }
  })

  test("a form sends only the figures its kind reads, inside the server's ranges", () => {
    expect(hostAlertDraft("cpu_high", { threshold: "92.5", minutes: "15" })).toEqual({
      params: { threshold: 92.5, minutes: 15 },
    })
    expect(hostAlertDraft("disk_filling", { threshold: "95", minutes: "30" })).toEqual({
      params: { threshold: 95 },
    })
    expect(hostAlertDraft("container_down", { threshold: "", minutes: "3" })).toEqual({
      params: { minutes: 3 },
    })
    expect(hostAlertDraft("backup_failed", { threshold: "x", minutes: "y" })).toEqual({
      params: {},
    })
    expect(hostAlertDraft("disk_filling", { threshold: "100", minutes: "" }).problem).toBe(
      "The line is a percentage between 10 and 99.",
    )
    expect(hostAlertDraft("cpu_high", { threshold: "", minutes: "10" }).problem).toBeDefined()
    expect(hostAlertDraft("memory_high", { threshold: "90", minutes: "1.5" }).problem).toBe(
      "The minutes are a whole number between 1 and 1440.",
    )
    expect(hostAlertFields("disk_filling")).toEqual({ threshold: true, minutes: false })
    expect(hostAlertFields("backup_failed")).toEqual({ threshold: false, minutes: false })
    expect(readsMetrics("container_down")).toBe(false)
    expect(readsMetrics("disk_filling")).toBe(true)
  })

  test("a failed ping takes precedence over an earlier success and a broken setting over a pause", () => {
    const off = { configured: false, enabled: false, intervalSeconds: 60 }
    const paused = { ...off, configured: true }
    const enabled = { ...paused, enabled: true }
    const accepted = { ...enabled, lastSuccess: "2026-12-16T01:00:00Z" }
    expect(heartbeatStatus(off).label).toBe("Off")
    expect(heartbeatStatus(paused).label).toBe("Paused")
    expect(heartbeatStatus({ ...paused, error: "Unreadable" }).label).toBe("Needs attention")
    expect(heartbeatStatus(enabled).label).toBe("Waiting for first ping")
    expect(heartbeatStatus(accepted).label).toBe("Last ping accepted")
    expect(heartbeatStatus({ ...accepted, error: "Timed out" }).label).toBe("Ping failed")
  })

  test("durations and cadence read as words", () => {
    expect(minutesWords(1)).toBe("1 min")
    expect(minutesWords(90)).toBe("90 min")
    expect(minutesWords(180)).toBe("3 h")
    expect(minutesWords(1440)).toBe("1 day")
    expect(minutesWords(2880)).toBe("2 days")
    expect(cadenceWords(60)).toBe("every minute")
    expect(cadenceWords(300)).toBe("every 5 minutes")
  })

  test("a muted subject is neither firing nor holding", () => {
    expect(
      hostAlertCounts([
        { state: "firing", muted: false },
        { state: "firing", muted: true },
        { state: "pending", muted: false },
        { state: "quiet", muted: true },
      ]),
    ).toEqual({ firing: 1, holding: 1 })
  })
})

test("a kind's card says its default as one fact", () => {
  expect(hostAlertFact("cpu_high")).toBe("90% or more over 10 min")
  expect(hostAlertFact("disk_filling")).toBe("90% of space or inodes")
  expect(hostAlertFact("container_down")).toBe("down for 2 min")
  for (const kind of HOST_ALERT_KINDS) expect(hostAlertFact(kind).length).toBeLessThanOrEqual(32)
})
