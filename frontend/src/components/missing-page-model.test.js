import { expect, test } from "bun:test"
import { nearestPage } from "./missing-page-model"

const admin = () => true
const reader = (capability) => capability === "read"

test("an address under a page offers that page", () => {
  expect(nearestPage("/metrics/no-such-view", admin)).toMatchObject({
    title: "Metrics",
    href: "/metrics",
  })
  expect(nearestPage("/docker/images/a/b", admin)).toMatchObject({
    title: "Images",
    href: "/docker/images",
  })
  expect(nearestPage("/account/nowhere", admin)?.href).toBe("/account")
})

test("a section's own name wins over its landing page's", () => {
  expect(nearestPage("/docker/nowhere", admin)).toMatchObject({ title: "Docker", href: "/docker" })
})

test("a landing page that is a list is offered under the name it is headed with", () => {
  expect(nearestPage("/deploy/a/b/c/d/e", admin)).toMatchObject({
    title: "Projects",
    href: "/deploy",
  })
  expect(nearestPage("/databases/a/b", admin)?.title).toBe("Databases")
  expect(nearestPage("/processes/a/b", admin)?.title).toBe("Processes")
})

test("an address under no page offers nothing, and the Overview is never the nearest", () => {
  expect(nearestPage("/this-page-does-not-exist", admin)).toBeUndefined()
  expect(nearestPage("/", admin)).toBeUndefined()
  // A prefix that is not a whole part of the path is another address.
  expect(nearestPage("/metricsandmore", admin)).toBeUndefined()
})

test("a page the role does not reach is not offered", () => {
  expect(nearestPage("/metrics/alerts/nope", admin)?.href).toBe("/metrics/alerts")
  // Alerts is an administrator's: a reader is offered Metrics above it.
  expect(nearestPage("/metrics/alerts/nope", reader)?.href).toBe("/metrics")
})
