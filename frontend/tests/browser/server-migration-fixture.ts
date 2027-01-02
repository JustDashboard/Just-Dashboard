import { type Page } from "@playwright/test"
import { mockOnboarding } from "./onboarding-fixture"

/**
 * What the server migration guide reads: one reverse proxy in a container, the projects, databases
 * and sites it finds on the server, and what has been saved of an earlier review.
 */

export async function inventory(page: Page, needsOnboarding = false) {
  const { saved } = await mockOnboarding(page, { needsOnboarding })
  const state = {
    saved,
    connected: false,
    missing: false,
    portsFailed: false,
    truncatedFiles: false,
    writes: [] as string[],
  }
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith("/api/v1/") && request.method() !== "GET") state.writes.push(path)
  })
  await page.route("**/api/v1/docker/containers/", (route) =>
    route.fulfill({
      json: state.missing
        ? []
        : [
            {
              id: "7ca1",
              name: "edge",
              state: "running",
              image: "jc21/nginx-proxy-manager",
              composeStack: "front",
              command: "private-marker",
              ports: [{ publicPort: 443, privatePort: 443, type: "tcp" }],
            },
          ],
    }),
  )
  await page.route("**/api/v1/docker/stacks/", (route) =>
    route.fulfill({
      json: [
        { name: "front", state: "running", managed: true, services: [{ name: "edge" }] },
        { name: "old", state: "running", managed: false, services: [] },
      ],
    }),
  )
  await page.route("**/api/v1/proxy/status", (route) =>
    route.fulfill({ json: { nginx: true, caddy: false } }),
  )
  await page.route("**/api/v1/proxy/vhosts", (route) =>
    route.fulfill({
      json: [
        {
          name: "app.conf",
          kind: "nginx",
          enabled: true,
          formEditable: true,
          serverNames: ["app.example.org"],
          listen: ["443 ssl"],
          upstreams: ["https://u:private-marker@upstream"],
          tls: true,
        },
      ],
    }),
  )
  await page.route("**/api/v1/ports", (route) =>
    state.portsFailed
      ? route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "private-marker" } },
        })
      : route.fulfill({ json: [{ port: 80, protocol: "tcp", process: "nginx" }] }),
  )
  await page.route("**/api/v1/databases/inventory", (route) =>
    route.fulfill({
      json: {
        instances: [
          {
            kind: "server",
            key: "docker:pg",
            name: "pg",
            driver: "postgres",
            label: "PostgreSQL",
            connectable: true,
            source: "docker",
            state: "running",
            credentials: "needed",
            endpoints: [{ kind: "tcp", port: 5432 }],
            user: "private-marker",
            connections: state.connected ? [19] : [],
          },
        ],
        scans: [
          { source: "docker", ok: true },
          { source: "files", ok: true, truncated: state.truncatedFiles },
        ],
        ignored: [],
        detail: "full",
      },
    }),
  )
  return state
}
