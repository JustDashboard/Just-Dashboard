import { describe, expect, test } from "bun:test"
import { notLiveYet, sharedState } from "./shared-variables-reading"

const reads = (projectId, projectName, variable, waiting = false) => ({
  projectId,
  projectName,
  environmentId: projectId * 10,
  environmentName: "production",
  environmentKind: "production",
  variable,
  waiting,
})

const stripe = {
  name: "STRIPE_SECRET_KEY",
  usedBy: [reads(7, "api", "STRIPE_KEY", true), reads(8, "shop", "STRIPE_SECRET_KEY")],
}
const region = { name: "REGION", usedBy: [reads(7, "api", "AWS_REGION")] }
const sentry = { name: "SENTRY_DSN", usedBy: [reads(8, "shop", "SENTRY_DSN", true)] }
const unread = { name: "UNUSED", usedBy: [] }

describe("sharedState", () => {
  test("what has a reader on an earlier value, or that all of it is live", () => {
    expect(sharedState([stripe, region, sentry, unread])).toEqual({
      tone: "warning",
      label: "2 not live yet",
    })
    expect(sharedState([region, unread])).toEqual({ tone: "running", label: "All live" })
    expect(sharedState([unread])).toEqual({ tone: "unknown", label: "Not read yet" })
  })
  test("a variable is not live yet while any reader waits", () => {
    expect(notLiveYet(stripe)).toBe(true)
    expect(notLiveYet(region)).toBe(false)
    expect(notLiveYet(unread)).toBe(false)
  })
})
