import { expect, test } from "bun:test"
import { exampleTarget, hasToolInputs, pathToolHref, selectToolHref } from "./tool-links"

test("choosing a tool keeps the page address but leaves every handoff field behind", () => {
  const link = new URL(
    "https://example.test/network/tools?tool=path&target=old&record=AAAA&port=53&protocol=udp&family=inet6&measure=1&container=postgres&target=another&keep=1#tools",
  )
  expect(selectToolHref(link, "subnet")).toBe("/network/tools?tool=subnet&keep=1#tools")
  expect(selectToolHref(new URL("https://example.test/network/tools"), "dns")).toBe(
    "/network/tools?tool=dns",
  )
})

test("a tool choice alone never resets its draft, and an explicit handoff still does", () => {
  const inputs = (query, tool) => hasToolInputs(new URLSearchParams(query), tool)
  expect(inputs("tool=dns", "dns")).toBe(false)
  expect(inputs("tool=path&keep=1", "path")).toBe(false)
  expect(inputs("tool=dns&record=AAAA", "dns")).toBe(true)
  expect(inputs("tool=ping&target=example.test", "ping")).toBe(true)
  expect(inputs("tool=path&container=postgres", "path")).toBe(true)
  expect(inputs("tool=ping&container=postgres", "ping")).toBe(false)
})

test("an old investigator address keeps every parameter on the tool", () => {
  expect(
    pathToolHref(
      new URLSearchParams("target=127.0.0.1&port=6432&protocol=tcp&family=inet&measure=1"),
    ),
  ).toBe("/network/tools?tool=path&target=127.0.0.1&port=6432&protocol=tcp&family=inet&measure=1")
  expect(pathToolHref({ container: "postgres" })).toBe(
    "/network/tools?tool=path&container=postgres",
  )
  expect(pathToolHref({})).toBe("/network/tools?tool=path")
})

test("the old address cannot choose another tool, and odd values travel encoded", () => {
  expect(pathToolHref({ tool: "ping", target: "::1", port: undefined })).toBe(
    "/network/tools?tool=path&target=%3A%3A1",
  )
  expect(pathToolHref({ target: ["a.test", "b.test"] })).toBe(
    "/network/tools?tool=path&target=a.test&target=b.test",
  )
})

test("an empty pane offers the first of the placeholder's examples", () => {
  expect(exampleTarget("example.com or 203.0.113.9")).toBe("example.com")
  expect(exampleTarget("eno1")).toBe("eno1")
  expect(exampleTarget(undefined)).toBeUndefined()
  expect(exampleTarget("  ")).toBeUndefined()
})
