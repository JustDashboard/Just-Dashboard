import { expect, test } from "bun:test"
import { FLOW_ANCHOR_VIEW, FLOW_VIEWS, flowHref, flowViewOf, coverageGaps } from "./views"

test("an address with no view opens the socket hours", () => {
  expect(flowViewOf(null)).toBe("hours")
  expect(flowViewOf(undefined)).toBe("hours")
  expect(flowViewOf("")).toBe("hours")
})

test("the address names the view, and a name that is none falls to the socket hours", () => {
  expect(flowViewOf("observer")).toBe("observer")
  expect(flowViewOf("sample")).toBe("sample")
  expect(flowViewOf("coverage")).toBe("hours")
})

test("the default view's address carries no tab", () => {
  expect(flowHref("hours")).toBe("/network/flows")
  expect(flowHref("observer")).toBe("/network/flows?tab=observer")
})

test("every block the picture leads to is in a view the page has", () => {
  for (const view of Object.values(FLOW_ANCHOR_VIEW)) expect(FLOW_VIEWS).toContain(view)
})

test("coverage separates missing hours from hours with one or several sampling gaps", () => {
  const hour = { failedSources: 0, truncatedSources: 0, omittedSources: 0, discardedIntervals: 0 }
  const hours = [
    hour,
    { ...hour, failedSources: 1, omittedSources: 2 },
    { ...hour, discardedIntervals: 5 },
  ]
  expect(coverageGaps(hours, false)).toBe("21 unrecorded · 2 incomplete")
  expect(coverageGaps(hours, true)).toBe("Coverage capped · gaps unknown")
  expect(coverageGaps([], false)).toBe("24 unrecorded · 0 incomplete")
})
