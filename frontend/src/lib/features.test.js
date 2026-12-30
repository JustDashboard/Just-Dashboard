import { expect, test } from "bun:test"
import {
  FEATURES,
  EXTRA_VIEWS,
  profileHidden,
  selectionProfile,
  toggleFeature,
  workspaceName,
} from "./features"
import { NAV, shownFor } from "@/components/shell/nav"
import { SECTION_KEYS } from "./sidebar-sections"

test("the three setups round trip, including a custom selection of all tools", () => {
  const all = FEATURES.map(({ key }) => key)
  expect(new Set(all).size).toBe(all.length)
  for (const key of all) expect(SECTION_KEYS).toContain(key)
  for (const profile of [
    "essentials",
    "full",
    "custom:deploy,proxy",
    "custom:vms",
    "custom:" + all.join(","),
  ]) {
    expect(selectionProfile(profileHidden(profile))).toBe(profile)
  }
})

test("only exact personal presets are marked as selected", () => {
  const essentials = profileHidden("essentials")
  expect(workspaceName(essentials)).toBe("Essentials")
  expect(workspaceName(profileHidden("full"))).toBe("Full")
  expect(workspaceName(toggleFeature(essentials, EXTRA_VIEWS))).toBe("Custom")
  expect(workspaceName(new Set(["docker"]))).toBe("Custom")
})

test("Essentials leaves eight admin destinations and Full includes virtual machines", () => {
  const visible = (hidden, path = "/", can = () => true) =>
    NAV.flatMap((group) => group.items)
      .filter((item) => shownFor(item, hidden, path, can))
      .map((item) => item.title)
  const hidden = profileHidden("essentials")
  expect(visible(hidden)).toEqual([
    "Overview",
    "Monitoring",
    "Docker",
    "Terminal",
    "Files",
    "Server security",
    "Host admin",
    "Dashboard settings",
  ])
  const full = visible(profileHidden("full"))
  expect(full).toHaveLength(20)
  expect(full).toContain("Virtual machines")
  const custom = profileHidden("custom:vms")
  expect(custom).toEqual(toggleFeature(hidden, "vms"))
  expect(visible(custom)).toContain("Virtual machines")
  expect(visible(hidden, "/map")).toContain("Server map")
  expect(visible(hidden, "/", () => false)).not.toContain("Terminal")
  const next = toggleFeature(hidden, "git")
  expect(visible(next)).toContain("Local Git")
  expect(visible(next)).not.toContain("GitHub")
  expect(visible(hidden)).not.toContain("Local Git")
  expect(next.has(EXTRA_VIEWS)).toBe(true)
})
