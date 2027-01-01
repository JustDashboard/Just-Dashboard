import type { Page } from "@playwright/test"
import { json, mockProxy } from "./proxy-fixtures"

/** A host with one rule on its sites, the site that fires it, and the channel it can tell. */
export async function mockAlerts(page: Page) {
  await mockProxy(page, { included: true })
  const now = new Date().toISOString()
  await page.route("**/api/v1/proxy/alerts", (route) =>
    json(route, {
      intervalSeconds: 300,
      lastPass: now,
      rules: [
        {
          id: 1,
          kind: "site_errors",
          params: { threshold: 5, minutes: 15, minRequests: 20 },
          channels: [],
          enabled: true,
          createdAt: now,
          updatedAt: now,
        },
      ],
      subjects: [
        {
          ruleId: 1,
          kind: "site_errors",
          subject: "legacy.example.com",
          level: "danger",
          label: "legacy.example.com",
          detail: "12% answered 5xx",
          state: "firing",
          since: now,
          muted: false,
        },
      ],
      history: [],
    }),
  )
  await page.route("**/api/v1/deploy/notifications", (route) =>
    json(route, [
      {
        id: 1,
        name: "#ops",
        kind: "slack",
        url: "",
        target: "hooks.slack.com/services/T0",
        events: [],
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ]),
  )
}
