import type { Page } from "@playwright/test"
import { DOCKER_CONTAINERS, dockerStats, mockDockerHost } from "./docker-fixture"
import { showcaseFleet } from "./deploy-fixture"

/**
 * The Containers page's host: the Docker overview's (`docker-fixture`), with
 * three compose projects, two containers started by hand and two in trouble,
 * and what a server running the dashboard adds to it: two deployments'
 * containers, one a single container on a digest and one a compose
 * deployment's two services, the dashboard's own backend, and a container
 * started by hand whose tag has since moved on, so Docker knows its image
 * only by its digest, held to two cores and using nearly both. The fleet
 * (`showcaseFleet`) names the two deployments, and a remove is recorded with
 * the other actions.
 */

const MB = 1024 * 1024

function labelled(environment: number, release: number) {
  return {
    "io.just-dashboard.managed": "true",
    "io.just-dashboard.environment-id": String(environment),
    "io.just-dashboard.release-number": String(release),
  }
}

const base = DOCKER_CONTAINERS.find((c) => c.name === "portainer")!

/** The short id `docker ps` prints for the edge proxy's image, which is all it is known by. */
export const EDGE_IMAGE = "5f1c2b9d8e7a"

const EXTRA = [
  {
    ...base,
    id: "aa11".padEnd(64, "0"),
    name: "jd-e110-r7",
    names: ["jd-e110-r7"],
    image: "sha256:5f1c2b9d8e7a6f5c4b3a2918273645546372819aabbccddeeff00112233445566",
    labels: labelled(110, 7),
    exposure: [],
  },
  {
    ...base,
    id: "bb22".padEnd(64, "0"),
    name: "jd-e111-web-1",
    names: ["jd-e111-web-1"],
    image: "registry.gitlab.com/acme/shop:2.4.0",
    composeStack: "jd-e111",
    composeService: "web",
    labels: labelled(111, 12),
    exposure: [],
  },
  {
    ...base,
    id: "cc33".padEnd(64, "0"),
    name: "jd-e111-db-1",
    names: ["jd-e111-db-1"],
    image: "postgres:16-alpine",
    composeStack: "jd-e111",
    composeService: "db",
    labels: labelled(111, 12),
    exposure: [],
  },
  {
    ...base,
    id: "dd44".padEnd(64, "0"),
    name: "just-dashboard-backend-1",
    names: ["just-dashboard-backend-1"],
    image: "ghcr.io/justdashboard/backend:0.9.1",
    composeStack: "just-dashboard",
    composeService: "backend",
    labels: {},
    exposure: [],
  },
  {
    ...base,
    id: "ee55".padEnd(64, "0"),
    name: "edge-proxy",
    names: ["edge-proxy"],
    image: `sha256:${EDGE_IMAGE}${"0".repeat(52)}`,
    labels: {},
    exposure: [],
    cpuLimit: 2,
  },
]

export const ALL = [...DOCKER_CONTAINERS, ...EXTRA]

const EXTRA_STATS = EXTRA.map((c, index) => ({
  ...dockerStats()[0],
  id: c.id,
  name: c.name,
  cpuPercent: [3.1, 18.4, 6.2, 9.8, 190][index],
  memUsage: [96, 288, 412, 141, 64][index] * MB,
  memLimited: false,
  memPercent: 1,
}))

/** The Docker host, the extra containers, the fleet that names two of them, and a remove. */
export async function mockContainers(page: Page, { fleet = true }: { fleet?: boolean } = {}) {
  const mocks = await mockDockerHost(page, { containers: ALL })
  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    const first = [...dockerStats(), ...EXTRA_STATS]
    ws.send(JSON.stringify({ type: "containers", data: ALL, ts: 0 }))
    ws.send(JSON.stringify({ type: "stats", data: first, ts: 0 }))
    // A second frame two seconds on, so the network column has a rate to say.
    const timer = setTimeout(() => {
      const later = new Date(Date.now() + 2000).toISOString()
      const next = first.map((stat, index) => ({
        ...stat,
        ts: later,
        netRx: stat.netRx + (index + 1) * 2600,
        netTx: stat.netTx + (index + 1) * 900,
      }))
      try {
        ws.send(JSON.stringify({ type: "stats", data: next, ts: 0 }))
      } catch {
        // The page has gone.
      }
    }, 300)
    ws.onClose(() => clearTimeout(timer))
  })
  await page.route(/\/api\/v1\/deploy\/\?view=fleet$/, (route) =>
    fleet
      ? route.fulfill({
          json: {
            deployments: showcaseFleet,
            activeWork: [],
            slots: { heavyUsed: 0, heavyCapacity: 1, lightUsed: 0, lightCapacity: 4 },
          },
        })
      : route.fulfill({ status: 403, json: { error: { code: "forbidden", message: "No" } } }),
  )
  await page.route(/\/api\/v1\/docker\/containers\/[0-9a-f]+(\?.*)?$/, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    const id = new URL(route.request().url()).pathname.split("/").pop()
    mocks.actions.push(`${ALL.find((c) => c.id === id)?.name ?? id}/remove`)
    return route.fulfill({ json: {} })
  })
  return mocks
}
