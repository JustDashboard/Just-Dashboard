import { expect, test } from "bun:test"
import { sidebarPin } from "./sidebar-pins"
import { shownFor } from "./nav"

test("persisted shortcuts can only resolve known navigation routes", () => {
  for (const path of [
    "//example.org",
    "javascript:alert(1)",
    "/files?path=/tmp",
    "/deploy/1/other",
    "/deploy/2/logs?q=abc",
    "/databases/3/query",
    null,
    {},
  ])
    expect(sidebarPin(path)).toBeUndefined()
  expect(sidebarPin("/deploy/7").title).toBe("Project #7")
  expect(sidebarPin("/deploy/7/logs", { "/deploy/7": "shop" }).title).toBe("shop · Logs")
  expect(sidebarPin("/databases/12").title).toBe("Database #12")
  expect(sidebarPin("/docker/containers").title).toBe("Containers")
})
test("pins keep role, proxy and hub restrictions", () => {
  const shown = (path) => shownFor(sidebarPin(path), new Set(), "/", () => false, false, false)
  for (const path of [
    "/terminal",
    "/deploy/credentials",
    "/dashboard/hub",
    "/proxy/config",
    "/account/users",
  ])
    expect(shown(path)).toBe(false)
  expect(shown("/docker")).toBe(true)
})
