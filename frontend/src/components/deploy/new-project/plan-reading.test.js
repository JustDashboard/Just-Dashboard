import { expect, test } from "bun:test"
import { checkTarget, composeNamedVolumes, planGroups, variablesFact } from "./plan-reading"

const flow = {
  name: "shop",
  profile: "web",
  sourceLabel: "acme/shop",
  source: { kind: "git", mode: "git_url", url: "https://github.com/acme/shop.git", ref: "main" },
  candidate: { framework: "nextjs", needsDecision: [] },
  detection: { source: { kind: "git", revision: "a12bc34d56ef7890a12bc34d56ef7890a12bc34d" } },
  configuration: {
    build: {
      method: "recipe",
      recipe: "node",
      buildCommand: "bun run build",
      startCommand: "bun start",
    },
    runtime: { internalPort: 3000, strategy: "blue_green", mounts: [] },
    domains: [{ hostname: "shop.example.com", https: true }],
    checks: [
      {
        name: "Shop answers",
        kind: "http",
        phase: "readiness",
        config: { path: "/healthz", attempts: 30, intervalSeconds: 2 },
      },
    ],
    variables: [],
    dependencies: [],
  },
}

const rows = (groups) =>
  Object.fromEntries(groups.flatMap((group) => group.rows).map((row) => [row.key, row]))

test("the rail reads each part of a repository's plan as the product it is", () => {
  const plan = rows(
    planGroups({ flow, branch: "main", errors: {}, variableCount: 0, checking: false }),
  )
  expect(plan.source).toMatchObject({
    product: "github",
    reading: "acme/shop",
    ref: { branch: "main" },
  })
  expect(plan.build).toMatchObject({
    product: "nextjs",
    reading: "Automatic recipe · Next.js",
    code: "bun run build",
  })
  expect(plan.container).toMatchObject({
    reading: "Port 3000 · candidate first",
    code: "bun start",
  })
  expect(plan.address).toMatchObject({ product: "lets-encrypt", facts: "HTTPS" })
  expect(plan.checks).toMatchObject({ code: "GET /healthz", tone: "default" })
  // An unbounded container is the one omission the rail says out loud.
  expect(plan.limits).toMatchObject({ reading: "No memory or CPU limit", tone: "warning" })
})

test("the steps hold the parts they decide, and a worker has no address", () => {
  const groups = planGroups({
    flow: { ...flow, profile: "worker", configuration: { ...flow.configuration, domains: [] } },
    errors: {},
    variableCount: 0,
    checking: false,
  })
  expect(groups.map((group) => [group.step, group.rows.map((row) => row.key)])).toEqual([
    ["project", ["source", "build"]],
    ["runtime", ["container", "checks", "limits", "storage"]],
    ["variables", ["variables"]],
    ["review", ["preflight"]],
  ])
})

test("preflight's answer is read as what stands between the plan and Deploy", () => {
  const reading = (findings, acknowledged) =>
    rows(
      planGroups({ flow, errors: {}, variableCount: 0, checking: false, findings, acknowledged }),
    ).preflight
  expect(reading(undefined)).toMatchObject({
    reading: "Asked when you reach Review",
    tone: "default",
  })
  expect(reading([{ severity: "pass" }, { severity: "pass" }])).toMatchObject({
    reading: "2 checks passed",
    tone: "passed",
  })
  expect(reading([{ severity: "pass" }, { severity: "warning" }])).toMatchObject({
    reading: "1 to acknowledge · 1 passed",
    tone: "warning",
  })
  expect(reading([{ severity: "blocked" }, { severity: "warning" }])).toMatchObject({
    reading: "1 to fix before it deploys",
    tone: "danger",
  })
  expect(reading([{ severity: "warning", code: "slow" }], ["slow"])).toMatchObject({
    reading: "1 acknowledged · 0 passed",
    tone: "passed",
  })
  expect(reading([{ severity: "pass" }, { severity: "unavailable" }])).toMatchObject({
    reading: "1 unavailable · 1 passed",
    tone: "warning",
  })
})

test("a required variable with nothing behind it is named on the rail", () => {
  const plan = rows(
    planGroups({
      flow: {
        ...flow,
        configuration: {
          ...flow.configuration,
          variables: [{ name: "API_KEY", sensitivity: "secret", required: true }],
        },
      },
      errors: {},
      variableCount: 0,
      checking: false,
    }),
  )
  expect(plan.variables).toMatchObject({
    reading: "1 value still needed",
    code: "API_KEY",
    tone: "warning",
  })
})

test("checks and variable counts read the way Review reads them", () => {
  expect(checkTarget({ kind: "http", config: { path: "/", acceptAnyAnswer: true } })).toBe(
    "GET / (any answer)",
  )
  expect(checkTarget({ kind: "docker_health" })).toBe("the image's HEALTHCHECK")
  // A game template's own checks name the protocol, not just the socket.
  expect(checkTarget({ kind: "game_handshake", config: { port: 25565 } })).toBe(
    "a Minecraft status handshake on 25565",
  )
  expect(checkTarget({ kind: "udp_probe", config: { port: 19132, payload: "01" } })).toBe(
    "an answered datagram on 19132/udp",
  )
  expect(variablesFact(3, 0)).toBe("3 declared")
  expect(variablesFact(0, 0)).toBe("None")
})

test("a template's stack reads as the template, pulled rather than built, keeping its volumes", () => {
  const stack = {
    ...flow,
    name: "blog",
    profile: "compose",
    sourceLabel: "WordPress",
    source: {
      kind: "compose",
      mode: "blueprint",
      blueprintId: "wordpress",
      blueprintVersion: "1.0.0",
    },
    candidate: { needsDecision: [] },
    detection: {
      source: { kind: "compose", template: "wordpress@1.0.0", digest: "sha256:abc" },
      compose: {
        services: [
          {
            name: "wordpress",
            mounts: ["site:/var/www/html", "./uploads.ini:/usr/local/etc/php/conf.d/uploads.ini"],
          },
          { name: "db", mounts: ["database:/var/lib/mysql"] },
        ],
      },
    },
    configuration: {
      ...flow.configuration,
      build: { method: "compose", primaryService: "wordpress" },
      runtime: { internalPort: 80, strategy: "stop_first", mounts: [] },
    },
  }
  const rows = planGroups({ flow: stack, errors: {}, variableCount: 0, checking: false }).flatMap(
    (group) => group.rows,
  )
  const source = rows.find((row) => row.key === "source")
  expect(source?.code).toBe("wordpress@1.0.0")
  expect(rows.find((row) => row.key === "build")?.reading).toBe("No build · a reviewed template")
  // Only the stack's own named volumes are what it keeps; a bind is not.
  expect(composeNamedVolumes(stack)).toEqual([
    { service: "wordpress", name: "site", target: "/var/www/html" },
    { service: "db", name: "database", target: "/var/lib/mysql" },
  ])
  expect(composeNamedVolumes(flow)).toEqual([])
})
