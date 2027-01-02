import { expect, test, type Page } from "@playwright/test"
import { mockKeys } from "./api-keys-fixture"
import { mockCommandSearch } from "./command-search-fixture"
import { backupJob, mockFleet } from "./database-fleet-fixture"
import { mockNewProject, mockProject, now, showcaseStatsFrame } from "./deploy-fixture"
import { mockDockerEngine } from "./docker-engine-fixture"
import { mockHost, user as operator } from "./host-fixture"
import { mockHostLogs } from "./host-logs-fixture"
import { PG, mockLensLogs } from "./logs-lens-fixture"
import { mockNetwork } from "./network-fixture"
import { mockOverview } from "./overview-fixture"
import { mockHost as mockPackagesHost } from "./packages-fixture"
import { mockOverview as mockProxyOverview, mockShowcase, scan } from "./proxy-fixtures"
import { mockRemoteDesktop, overview as remoteOverview } from "./remote-desktop-fixture"
import { mockIntrusion } from "./security-intrusion-fixture"
import { mockServerMap } from "./server-map-fixture"
import { mockStacks } from "./stacks-fixture"
import { mockSystemUsers } from "./system-users-fixture"
import { jobs, mockWorkbench } from "./workbench-fixture"
import { stillFrame } from "./risen"

/**
 * The README pictures (`docs/readme/`), taken from the fixtures the other
 * specs use. Not a check: it runs only when `JD_README_SHOTS` names the
 * directory the frames go to, against a build serving the release's version.
 *
 *   JD_README_SHOTS=/tmp/readme JD_BROWSER_BASE_URL=http://127.0.0.1:<port> \
 *     bunx playwright test tests/browser/readme-shots.spec.ts --workers=1
 *
 * Each frame is 1440×900 at twice the density; the frames are then saved
 * 2000 pixels wide as 256-colour palettes (see `docs/readme/` in the
 * repository map). `JD_README_ONLY` takes a comma-separated list of names.
 * Twelve frames need a helper a spec keeps to itself: files, git, terminal,
 * excalidraw, processes (Scheduled), security, and the six database ones.
 * Those are taken from an untracked copy of that spec with a capture
 * appended, and the three a database spec already takes under `@shots`
 * (`database-assistant`, `database-explain`, `database-pitr`) come from
 * running those with `JD_SHOTS` set.
 *
 * Nothing in a frame may name a real person, host, address or token: the
 * repository is public. Where a fixture does, `neutral` draws another name
 * just before the picture is taken.
 */

const dir = process.env.JD_README_SHOTS
const only = process.env.JD_README_ONLY?.split(",").filter(Boolean)

test.skip(!dir, "set JD_README_SHOTS to a directory to take the README pictures")
test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  colorScheme: "dark",
  contextOptions: { reducedMotion: "reduce" },
  launchOptions: { args: ["--font-render-hinting=none"] },
})
test.describe.configure({ timeout: 120_000 })

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
})

/** Waits for the network to go quiet and for the page to come to rest. */
async function settle(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {})
  await stillFrame(page)
}

async function shot(page: Page, name: string) {
  await settle(page)
  await page.addStyleTag({
    content:
      "[data-sonner-toaster]{display:none!important}*{caret-color:transparent!important}:focus-visible{outline:none!important;box-shadow:none!important}",
  })
  await page.mouse.move(0, 0)
  await stillFrame(page)
  await neutral(page)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

/**
 * What the fixtures took from the servers they were written on, and the
 * address of the server under test, drawn as made-up names. Last before the
 * picture: a page that draws again would put the fixture's words back.
 */
async function neutral(page: Page) {
  const names: [string, string][] = [
    [new URL(page.url()).origin, "https://dashboard.example.com"],
    ["Ion Popescu", "Ada Byrne"],
    ["Maria Rusu", "Grace Kern"],
    ["/home/ubuntu/", "/srv/"],
    ["Just-Dashboard", "just-dashboard"],
    ["epgjauto", "reports"],
    ["LOL", "wiki"],
    ["zoro", "guest"],
  ]
  await page.evaluate((names) => {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walk.nextNode()) {
      const node = walk.currentNode as Text
      const text = names.reduce((now, [from, to]) => now.replaceAll(from, to), node.data)
      const whole = text === "ion" ? "ada" : text
      if (whole !== node.data) node.data = whole
    }
  }, names)
}

const frames: { name: string; take: (page: Page) => Promise<void> }[] = [
  {
    name: "overview",
    take: async (page) => {
      await mockOverview(page)
      await page.goto("/")
    },
  },
  {
    name: "metrics",
    take: async (page) => {
      await mockHost(page)
      await page.goto("/metrics")
    },
  },
  {
    name: "system-users",
    take: async (page) => {
      await mockSystemUsers(page)
      await page.goto("/system-users")
    },
  },
  {
    name: "packages",
    take: async (page) => {
      await mockPackagesHost(page)
      await mockHostLogs(page)
      await page.goto("/packages")
    },
  },
  {
    name: "backups",
    take: async (page) => {
      await mockWorkbench(page)
      await page.route("**/api/v1/auth/session", (route) => route.fulfill(json(operator)))
      await page.route("**/api/v1/backups/", (route) => route.fulfill(json(scrub(jobs))))
      await page.goto("/backups")
    },
  },
  {
    name: "api-keys",
    take: async (page) => {
      await mockKeys(page)
      await page.goto("/account/keys")
    },
  },
  {
    name: "command-palette",
    take: async (page) => {
      await mockCommandSearch(page)
      await page.goto("/account")
      await settle(page)
      await page
        .locator('[data-slot="sidebar-header"]')
        .getByRole("button", { name: /Search/ })
        .click()
      const palette = page.getByRole("dialog", { name: "Command palette" })
      await palette.getByRole("combobox", { name: "Search dashboard" }).fill("shop")
      await expect(palette.getByRole("option").first()).toBeVisible()
    },
  },
  {
    name: "logs",
    take: async (page) => {
      await mockLensLogs(page)
      await page.goto(`/logs?source=${encodeURIComponent(PG)}`)
    },
  },
  {
    name: "map",
    take: async (page) => {
      await mockServerMap(page)
      await page.goto("/map?system=system:project:1")
      await expect(page.locator(".react-flow__node").first()).toBeVisible()
    },
  },
  {
    name: "remote-desktop",
    take: async (page) => {
      await mockRemoteDesktop(page, { overview: scrub(remoteOverview()) })
      await page.goto("/remote-desktop")
    },
  },
  {
    name: "proxy",
    take: async (page) => {
      // The overview's own host: nine sites with their hour, the upstream
      // check and the certificates, which the showcase's three do not fill.
      await mockProxyOverview(page)
      await page.goto("/proxy")
      await expect(page.locator("[data-site-reading=hour]").first()).toContainText("req/h")
    },
  },
  {
    name: "proxy-sites",
    take: async (page) => {
      await mockShowcase(page)
      await proxyTraffic(page)
      await page.goto("/proxy/sites")
    },
  },
  {
    name: "proxy-certificates",
    take: async (page) => {
      await mockShowcase(page)
      await page.goto("/proxy/certificates")
    },
  },
  {
    name: "proxy-tls",
    take: async (page) => {
      await mockShowcase(page)
      await page.route("**/api/v1/certificates/scan**", (route) =>
        route.fulfill(json({ ...scan, domain: "mail.example.com", port: 8443 })),
      )
      await page.goto("/proxy/tls?domain=mail.example.com%3A8443")
      await expect(page.getByRole("heading", { name: "mail.example.com:8443" })).toBeVisible()
    },
  },
  ...(
    [
      ["network", "/network"],
      ["network-firewall", "/network/firewall"],
      ["network-tools", "/network/tools"],
      ["network-vpn", "/network/vpn"],
    ] as const
  ).map(([name, path]) => ({
    name,
    take: async (page: Page) => {
      await mockNetwork(page)
      await mockHostLogs(page)
      await page.goto(path)
    },
  })),
  {
    name: "databases",
    take: async (page) => {
      // Three of the five on a nightly job and every one watched, so the
      // frame shows both lines: one that offers Schedule backups, one answered.
      const now = Date.now()
      await mockFleet(page, {
        dumps: { 4: null, 5: 60 },
        jobs: [
          backupJob(3, {
            name: "Databases",
            databaseDumps: [1, 2, 7],
            lastRun: {
              id: 9,
              jobId: 3,
              status: "success",
              startedAt: new Date(now - 3 * 3_600_000).toISOString(),
              endedAt: new Date(now - 3 * 3_600_000 + 40_000).toISOString(),
              sizeBytes: 26_400_000,
            },
          }),
        ],
        alerts: {
          rules: ["down", "disk", "connections", "backup_failed", "backup_missed"].map(
            (kind, index) => ({
              id: index + 1,
              connectionId: null,
              kind,
              threshold: 0,
              minutes: 2,
              cooldownMinutes: 30,
              notifyRecovery: true,
              channels: [],
              enabled: true,
              createdAt: new Date(now).toISOString(),
              updatedAt: new Date(now).toISOString(),
            }),
          ),
        },
        channels: [{ id: 1, name: "Ops Slack", kind: "slack", enabled: true }],
      })
      await page.goto("/databases")
    },
  },
  ...(
    [
      ["deployments", "/deploy"],
      ["deployment", "/deploy/7"],
      ["deployment-releases", "/deploy/7/deployments"],
      ["deployment-runtime", "/deploy/7/runtime"],
      ["deployment-domains", "/deploy/7/settings/domains"],
      ["deployment-notifications", "/deploy/notifications"],
    ] as const
  ).map(([name, path]) => ({
    name,
    take: async (page: Page) => {
      await mockProject(page, { showcase: true })
      // The fixture's one stats frame goes stale before the page settles, and
      // Runtime then says so beside its range: a frame a second keeps it live.
      if (name === "deployment-runtime")
        await page.routeWebSocket(
          /\/api\/v1\/docker\/containers\/[^/]+\/stats\/stream/,
          (socket) => {
            // On the showcase's clock, which starts 150 s after the fixture's `now`.
            const start = Date.now()
            const at = () => Date.parse(now) + 150_000 + (Date.now() - start)
            const send = () => socket.send(showcaseStatsFrame(socket.url(), at()))
            const timer = setInterval(send, 1000)
            socket.onClose(() => clearInterval(timer))
            send()
          },
        )
      await page.goto(path)
      if (name === "deployment-runtime")
        await expect(page.getByText(/Waiting for Docker|Readings stale|Connecting/)).toHaveCount(0)
    },
  })),
  {
    name: "deploy-new",
    take: async (page) => {
      await mockNewProject(page)
      await page.goto("/deploy/new?source=template")
    },
  },
  {
    name: "docker",
    take: async (page) => {
      await mockDockerEngine(page)
      await page.goto("/docker")
    },
  },
  {
    name: "stacks",
    take: async (page) => {
      await mockStacks(page)
      await page.goto("/docker/stacks")
    },
  },
  {
    name: "security-intrusion",
    take: async (page) => {
      await mockIntrusion(page)
      await page.goto("/security/intrusion")
    },
  },
  {
    name: "security-ssh",
    take: async (page) => {
      await mockIntrusion(page)
      await page.goto("/security/ssh")
    },
  },
]

/**
 * An hour of traffic over the showcase's three sites and one group in nginx's
 * error log: the showcase serves neither, and its pages would say they could
 * not read the access logs.
 */
async function proxyTraffic(page: Page) {
  const minute = (ago: number, total: number, failed: number) => {
    const start = new Date(Date.now() - ago * 60_000)
    start.setUTCSeconds(0, 0)
    return { start: start.toISOString(), total, refused: 0, failed, bytes: total * 18_000 }
  }
  const hour = (site: string, base: number, swing: number, p95: number) => {
    const points = Array.from({ length: 60 }, (_, i) => {
      const ago = 60 - i
      const total = Math.round(base + swing * Math.sin(i / 9) + ((i * 7) % 5))
      return minute(ago, total, i % 17 === 3 ? 1 : 0)
    })
    const requests = points.reduce((sum, p) => sum + p.total, 0)
    const failed = points.reduce((sum, p) => sum + p.failed, 0)
    return {
      site,
      file: `/etc/nginx/sites-available/${site}`,
      engine: "nginx",
      status: "available",
      requests,
      errorRate: failed / requests,
      bytes: requests * 18_000,
      complete: true,
      p95,
      points,
    }
  }
  await page.route("**/api/v1/proxy/traffic", (route) =>
    route.fulfill(
      json({
        observedAt: new Date().toISOString(),
        sites: [
          hour("app.example.com", 45, 12, 180),
          hour("shop.example.com", 24, 8, 140),
          hour("legacy.example.com", 9, 3, 410),
        ],
      }),
    ),
  )
  const at = new Date().toISOString()
  await page.route("**/api/v1/proxy/errors?**", (route) =>
    route.fulfill(
      json({
        scope: "main",
        path: "/var/log/nginx/error.log",
        exists: true,
        since: at,
        complete: true,
        lines: 3,
        groups: [
          {
            pattern: "upstream timed out",
            level: "error",
            count: 3,
            first: at,
            last: at,
            sample: "upstream timed out (110: Connection timed out) while reading response header",
            upstream: "http://127.0.0.1:3000",
            title: "The application took too long to answer",
            advice: "Look at what the application was doing.",
          },
        ],
      }),
    ),
  )
}

/**
 * A fixture's data with the account names, and the bucket named after one,
 * replaced by neutral ones, so no picture names a real account.
 */
function scrub<T>(value: T): T {
  if (Array.isArray(value)) return value.map(scrub) as T
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => {
      if (typeof inner === "string" && inner && ["username", "login", "author"].includes(key))
        return [key, "operator"]
      if (typeof inner === "string" && key === "bucket" && inner.endsWith("-backups"))
        return [key, "acme-backups"]
      return [key, scrub(inner)]
    }),
  ) as T
}

for (const frame of frames) {
  if (only && !only.includes(frame.name)) continue
  test(`readme ${frame.name}`, async ({ page }) => {
    await frame.take(page)
    await shot(page, frame.name)
  })
}
