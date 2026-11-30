import type { Page, Route } from "@playwright/test"
import { ALL } from "./docker-containers-fixture"
import { mockDockerHost } from "./docker-fixture"
import { showcaseFleet } from "./deploy-fixture"

/**
 * The Containers page's host for what the bulk verbs meet on a real server,
 * which `docker-containers-fixture` accepts without a word: the destructive
 * budget (ten calls at once and one a second after, each refusal a 429 with
 * `Retry-After: 1`, as `destrLim` answers), a container whose every action
 * fails, a fleet that fails before it answers, the other environments of a
 * project, and a containers socket that fails before its first list.
 */

const base = ALL.find((c) => c.name === "portainer")!

/** A running container of no project, made from the fixture's portainer. */
export function box(name: string, n: number, over: Record<string, unknown> = {}) {
  return {
    ...base,
    id: (0xb000 + n).toString(16).padEnd(64, "0"),
    name,
    names: [name],
    image: "nginx:1.27-alpine",
    labels: {},
    composeStack: undefined,
    composeService: undefined,
    exposure: [],
    ...over,
  }
}

/** Labels the deployment runtime starts a release with. */
export function released(environment: number, release: number) {
  return {
    "io.just-dashboard.managed": "true",
    "io.just-dashboard.environment-id": String(environment),
    "io.just-dashboard.release-number": String(release),
  }
}

export type BulkHost = {
  containers?: { id: string; name: string }[]
  /** Destructive calls let through at once before the budget refuses; one more a second after. */
  burst?: number
  /** Containers whose every action fails with a 500. */
  failing?: string[]
  /** The fleet's answers in turn, by status; the last one repeats. */
  fleet?: number[]
  /** Each project's environments and previews, by project id; any other has none. */
  environments?: Record<number, object[]>
  previews?: Record<number, object[]>
  /** The containers socket: a list (the default), an error before any, or a close before any. */
  socket?: "list" | "error" | "close"
  /** `GET /docker/containers/`'s answers in turn, by status; the last one repeats. */
  listing?: number[]
}

export type BulkMocks = {
  /** Every destructive call that reached the server, refused or not. */
  calls: { name: string; action: string; status: number }[]
  /** What went through, as `name/action`, Start included. */
  actions: string[]
  /** Changes what `GET /docker/containers/` answers from now on. */
  listing: number[]
}

const json = (route: Route, status: number, body: unknown, headers?: Record<string, string>) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body), headers })

const refusal = (code: string, message: string) => ({ error: { code, message } })

export async function mockBulkHost(page: Page, host: BulkHost = {}): Promise<BulkMocks> {
  const containers = host.containers ?? ALL
  await mockDockerHost(page, { containers })
  const mocks: BulkMocks = { calls: [], actions: [], listing: [...(host.listing ?? [200])] }

  await page.routeWebSocket(/\/api\/v1\/docker\/containers\/stream/, (ws) => {
    const socket = host.socket ?? "list"
    if (socket === "list") {
      ws.send(JSON.stringify({ type: "containers", data: containers, ts: 0 }))
      return
    }
    if (socket === "error") {
      ws.send(JSON.stringify({ type: "error", error: "listing containers: context deadline" }))
    }
    ws.close()
  })

  const listed = (route: Route) => {
    const status = mocks.listing.length > 1 ? mocks.listing.shift()! : mocks.listing[0]
    return status === 200
      ? json(route, 200, containers)
      : json(route, status, refusal("internal", "internal error"))
  }
  await page.route(/\/api\/v1\/docker\/containers\/(\?.*)?$/, (route) =>
    route.request().method() === "GET" ? listed(route) : route.fallback(),
  )

  const fleet = [...(host.fleet ?? [200])]
  await page.route(/\/api\/v1\/deploy\/\?view=fleet$/, (route) => {
    const status = fleet.length > 1 ? fleet.shift()! : fleet[0]
    return status === 200
      ? json(route, 200, {
          deployments: showcaseFleet,
          activeWork: [],
          slots: { heavyUsed: 0, heavyCapacity: 1, lightUsed: 0, lightCapacity: 4 },
        })
      : json(route, status, refusal("bad_gateway", "the dashboard is restarting"))
  })
  await page.route(/\/api\/v1\/deploy\/(\d+)\/(environments|previews)$/, (route) => {
    const [, id, kind] = new URL(route.request().url()).pathname.match(
      /\/deploy\/(\d+)\/(environments|previews)$/,
    )!
    const table = kind === "environments" ? host.environments : host.previews
    return json(route, 200, table?.[Number(id)] ?? [])
  })

  // The destructive budget: a bucket of `burst`, one back each second.
  const burst = host.burst ?? 1000
  let tokens = burst
  let filled = Date.now()
  const spend = () => {
    const now = Date.now()
    const back = Math.floor((now - filled) / 1000)
    if (back > 0) {
      tokens = Math.min(burst, tokens + back)
      filled += back * 1000
    }
    if (tokens < 1) return false
    tokens -= 1
    return true
  }
  await page.route(/\/api\/v1\/docker\/containers\/([0-9a-f]{64})(\/[a-z]+)?(\?.*)?$/, (route) => {
    const method = route.request().method()
    const path = new URL(route.request().url()).pathname
    const [, id, verb] = path.match(/\/containers\/([0-9a-f]{64})(?:\/([a-z]+))?$/) ?? []
    const action = method === "DELETE" && !verb ? "remove" : method === "POST" ? verb : undefined
    if (!action) return route.fallback()
    const name = containers.find((c) => c.id === id)?.name ?? id
    // Start is not a destructive route, and spends nothing.
    if (action !== "start" && !spend()) {
      mocks.calls.push({ name, action, status: 429 })
      return json(route, 429, refusal("rate_limited", "too many requests, slow down"), {
        "Retry-After": "1",
      })
    }
    if (host.failing?.includes(name)) {
      mocks.calls.push({ name, action, status: 500 })
      return json(route, 500, refusal("docker_error", `${name} refused: device or resource busy`))
    }
    mocks.calls.push({ name, action, status: 200 })
    mocks.actions.push(`${name}/${action}`)
    return json(route, 200, {})
  })
  return mocks
}
