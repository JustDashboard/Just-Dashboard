import { describe, expect, test } from "bun:test"
import { PURPOSES, SECTION_KEYS, pressPurpose, purposeShown, sectionOf } from "./sidebar-sections"

describe("sectionOf", () => {
  test("names the section a page is inside, at any depth and with a query", () => {
    expect(sectionOf("/proxy")).toBe("proxy")
    expect(sectionOf("/proxy/sites/shop")).toBe("proxy")
    expect(sectionOf("/proxy/sites?site=shop.example.com")).toBe("proxy")
    expect(sectionOf("/deploy/12/settings/domains")).toBe("deploy")
    expect(sectionOf("/system-users")).toBe("system-users")
  })

  // A rail that could hide these would have no way to say how the machine is,
  // and no way back to the switch that hid them.
  test("keeps Overview, Monitoring, Settings and the account out of reach", () => {
    for (const path of ["/", "/metrics", "/processes/pm2", "/logs", "/dashboard", "/account"]) {
      expect(sectionOf(path)).toBeNull()
    }
  })

  test("does not mistake a prefix for a section", () => {
    expect(sectionOf("/dockerfile")).toBeNull()
    expect(sectionOf("/network-tools")).toBeNull()
  })
})

describe("categories", () => {
  test("workspace shortcuts only control known, independent sections", () => {
    const assigned = PURPOSES.flatMap((purpose) => purpose.sections)
    expect(new Set(assigned).size).toBe(assigned.length)
    for (const key of assigned) expect(SECTION_KEYS).toContain(key)
    for (const key of SECTION_KEYS) expect(key).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
  })

  test("only routing the network is experimental, and it comes last", () => {
    expect(
      PURPOSES.filter((purpose) => purpose.stage === "experimental").map((p) => p.key),
    ).toEqual(["network"])
    expect(PURPOSES.at(-1)?.key).toBe("network")
  })
})

describe("pressPurpose", () => {
  const all = new Set(SECTION_KEYS)

  test("brings a purpose back whole, whether it was partly or wholly hidden", () => {
    const partly = new Set(["files", "remote-desktop", "network"])
    expect(purposeShown("workspace", partly, all)).toBe(false)
    const next = pressPurpose("workspace", partly, all)
    expect([...next]).toEqual(["network"])
    expect(purposeShown("workspace", next, all)).toBe(true)
  })

  test("takes a shown purpose out and leaves every other card as it was", () => {
    const shown = new Set(["network"])
    const next = pressPurpose("databases", shown, all)
    expect([...next].sort()).toEqual(["backups", "databases", "network"])
    expect(purposeShown("ship", next, all)).toBe(true)
    expect(purposeShown("workspace", next, all)).toBe(true)
  })

  test("leaves the sections the account is not offered alone", () => {
    const offered = new Set(SECTION_KEYS.filter((key) => key !== "remote-desktop"))
    const hidden = new Set(["remote-desktop"])
    expect(purposeShown("workspace", hidden, offered)).toBe(true)
    expect(pressPurpose("workspace", hidden, offered).has("remote-desktop")).toBe(true)
  })
})
