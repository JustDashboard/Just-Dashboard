import { expect, test } from "bun:test"
import { phoneTabs, tabFor, wholeScreen } from "./phone-tabs"

const all = () => true
const reader = (capability) => capability === "read"
const labels = (hidden, can = all) => phoneTabs(new Set(hidden), can).map((tab) => tab.label)

test("a phone's bar is Overview, Projects and Files", () => {
  expect(labels([])).toEqual(["Overview", "Projects", "Files"])
  expect(phoneTabs(new Set(), reader).map((tab) => tab.href)).toEqual(["/", "/deploy", "/files"])
})

test("a section put away gives its place to the next one of the rail", () => {
  // After Deployments the rail has Docker; after Files, Remote Desktop.
  expect(labels(["deploy"])).toEqual(["Overview", "Docker", "Files"])
  expect(labels(["files"])).toEqual(["Overview", "Projects", "Desktop"])
  // One an account may not open is passed over like one put away.
  expect(labels(["files"], reader)).toEqual(["Overview", "Projects", "Assistant"])
})

test("two places taken over never hold the same page", () => {
  const tabs = phoneTabs(new Set(["deploy", "docker", "vms", "databases", "git", "github"]), all)
  expect(tabs.map((tab) => tab.href)).toEqual(["/", "/terminal", "/files"])
  const both = phoneTabs(new Set(["deploy", "files", "docker"]), all).map((tab) => tab.href)
  expect(new Set(both).size).toBe(3)
})

test("the tab a page is under is lit, and More for every other page", () => {
  const tabs = phoneTabs(new Set(), all)
  expect(tabFor(tabs, "/")?.label).toBe("Overview")
  expect(tabFor(tabs, "/deploy/12/settings/build")?.label).toBe("Projects")
  expect(tabFor(tabs, "/files/editor")?.label).toBe("Files")
  expect(tabFor(tabs, "/docker/containers")).toBeUndefined()
  // The Overview is one page, not the root of all of them.
  expect(tabFor(tabs, "/account")).toBeUndefined()
})

test("pages that need the whole screen, and the way out of those without a head", () => {
  expect(wholeScreen("/terminal", null)).toEqual({ leave: "last" })
  expect(wholeScreen("/assistant", null)).toEqual({ leave: "last" })
  expect(wholeScreen("/deploy/12/assistant", null)?.leave).toEqual({
    href: "/deploy/12",
    label: "the project",
  })
  expect(wholeScreen("/databases/3/assistant", null)?.leave.href).toBe("/databases/3")
  expect(wholeScreen("/files/editor", null)).toEqual({ leave: undefined })
  // The address alone cannot tell whether the page has loaded its way back.
  expect(wholeScreen("/excalidraw/1", null)).toBeUndefined()
  expect(wholeScreen("/remote-desktop/4", null)).toBeUndefined()
  // A machine's page is a reading until its console is open.
  expect(wholeScreen("/vms/libvirt/demo", null)).toBeUndefined()
  expect(wholeScreen("/vms/libvirt/demo", "console")).toBeDefined()
  for (const page of ["/", "/files", "/remote-desktop", "/remote-desktop/new", "/excalidraw"])
    expect(wholeScreen(page, "console")).toBeUndefined()
})
