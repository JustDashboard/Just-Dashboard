import { expect, test, type Page } from "@playwright/test"
import { mockNetworkPage, rawOf, readOnly } from "./docker-network-page-fixture"

/**
 * A network's Configuration: Settings, the inspect document read as a
 * settings page that says only what is not Docker's default, and Inspect,
 * the document whole by section, both from one read of the raw route.
 */

const pane = (page: Page) => page.locator("[data-slot=network-configuration]")
const settings = (page: Page) => pane(page).locator("[data-slot=settings-column]")
const inspectSection = (page: Page) => pane(page).locator("[data-slot=docker-inspect-section]")
const inspectPanel = (page: Page) => pane(page).locator("[data-slot=docker-inspect]")
const section = (page: Page, title: string) =>
  settings(page)
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) })

// Several tests open three or four networks in turn.
test.describe.configure({ timeout: 90_000 })

async function openConfiguration(page: Page, name: string) {
  await page.goto(`/docker/networks/${name}?tab=configuration`)
  await expect(settings(page)).toBeVisible({ timeout: 15_000 })
}

const SHOP_COMPOSE = `services:
  api:
    image: example/shop-api:1.4
    networks: [default, backend]
  db:
    image: postgres:16-alpine
    networks: [backend]

networks:
  backend:
    internal: true
    labels:
      com.example.tier: data
`

test("Settings says only what is not Docker's default, in words", async ({ page }) => {
  const staging = rawOf("old-staging")!
  await mockNetworkPage(page, {
    raw: {
      "old-staging": {
        ...staging,
        Options: {
          "com.docker.network.bridge.name": "br-staging",
          "com.docker.network.driver.mtu": "1450",
          "com.docker.network.bridge.enable_icc": "false",
          "com.docker.network.bridge.enable_ip_masquerade": "true",
          "com.example.zone": "eu-1",
        },
        Labels: { team: "payments" },
      },
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })

  // A user bridge: its pool, and each option that is not the default.
  await openConfiguration(page, "old-staging")
  await expect(section(page, "Addresses").getByText("172.23.0.0/16")).toBeVisible()
  await expect(section(page, "Addresses").getByText("172.23.0.1")).toBeVisible()
  await expect(section(page, "Addresses").getByRole("button", { name: "Copy Subnet" })).toHaveCount(
    1,
  )
  const options = section(page, "Driver options")
  await expect(options.locator("dt")).toHaveText([
    "Device",
    "MTU",
    "Between members",
    "com.example.zone",
  ])
  await expect(options.getByText("Blocked", { exact: true })).toHaveAttribute(
    "title",
    /cannot reach each other/,
  )
  await expect(options.getByText("1450", { exact: true })).toBeVisible()
  // Masquerade left on is the expected answer, and says nothing.
  await expect(options.getByText("NAT", { exact: true })).toHaveCount(0)
  await expect(section(page, "Labels").getByText("team=payments")).toBeVisible()
  // Nothing here is Docker's own answer: no Behaviour, no Created, no id.
  await expect(section(page, "Behaviour")).toHaveCount(0)
  await expect(settings(page).getByText("Created")).toHaveCount(0)

  // The default bridge: only its pool (plus the collapsed Docker inspect section).
  await openConfiguration(page, "bridge")
  await expect(section(page, "Addresses").getByText("172.17.0.0/16")).toBeVisible()
  await expect(settings(page).getByRole("heading", { level: 2 })).toHaveText([
    "Addresses",
    "Docker inspect",
  ])
  await expect(settings(page).getByText("docker0")).toHaveCount(0)

  // A macvlan: its driver and the interface it rides on.
  await openConfiguration(page, "lan")
  await expect(section(page, "Behaviour").getByText("macvlan", { exact: true })).toBeVisible()
  await expect(section(page, "Driver options").getByText("enp3s0", { exact: true })).toBeVisible()

  // An internal network: no internet. Compose's own labels are Inspect's.
  await openConfiguration(page, "shop_backend")
  await expect(section(page, "Behaviour").getByText("None (internal)")).toBeVisible()
  await expect(section(page, "Labels")).toHaveCount(0)
  await expect(settings(page).getByText("com.docker.compose.project")).toHaveCount(0)
})

test("a compose network's block shows first, at the file's line numbers", async ({ page }) => {
  await mockNetworkPage(page, {
    stackConfig: { shop: { path: "/srv/shop/docker-compose.yml", content: SHOP_COMPOSE } },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await openConfiguration(page, "shop_backend")

  const compose = section(page, "Compose")
  await expect(compose.getByText("docker-compose.yml:10–13")).toBeVisible()
  const block = compose.getByLabel("The network in shop's docker-compose.yml")
  await expect(block).toContainText("internal: true")
  await expect(block).toContainText("com.example.tier: data")
  await expect(block).not.toContainText("postgres")
  await expect(block.locator("[data-slot=code-gutter]").first()).toHaveText("10")
  // It is the first section: the file is where the network is changed.
  await expect(settings(page).getByRole("heading").first()).toHaveText("Compose")

  // Compose's implicit default network is not in the file: nothing beyond the head's owner.
  await openConfiguration(page, "shop_default")
  await expect(section(page, "Compose")).toHaveCount(0)
})

test("Inspect is the document by section, filtered, masked until Reveal", async ({ page }) => {
  const backend = rawOf("shop_backend")!
  await mockNetworkPage(page, {
    raw: {
      shop_backend: {
        ...backend,
        Labels: { ...(backend.Labels as object), "app.token": "s3cret-netlabel" },
        Options: { "com.example.password": "s3cret-netopt" },
        Status: { IPAM: { Subnets: { "172.19.0.0/16": { IPsInUse: 7 } } } },
      },
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await openConfiguration(page, "shop_backend")

  // Settings draws the option and the operator's label, and hides both.
  await expect(pane(page).getByRole("radiogroup", { name: "Configuration view" })).toHaveCount(0)
  const settingsReveal = section(page, "Addresses").getByRole("button", { name: /^Reveal \d+$/ })
  await expect(settingsReveal).toHaveText("Reveal 2")
  await expect(settings(page)).not.toContainText("s3cret-netopt")
  await expect(settings(page)).not.toContainText("s3cret-netlabel")

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await expect(page).toHaveURL(/\?tab=inspect$/)
  const rail = inspectPanel(page).getByRole("navigation", {
    name: "Sections of the inspect document",
  })
  await expect(rail.getByRole("button")).toHaveText([
    /^Network\d+$/,
    /^IPAM\d+$/,
    /^Containers4$/,
    /^Options1$/,
    /^Labels4$/,
    /^Status1$/,
    /^Everything\d+$/,
  ])
  // It opens on the network's own fields.
  await expect(rail.getByRole("button", { name: /^Network/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  const inspectReveal = inspectPanel(page).getByRole("button", { name: /^Reveal \d+$/ })
  await expect(inspectReveal).toHaveText("Reveal 2")

  await rail.getByRole("button", { name: /^Labels/ }).click()
  await expect(inspectPanel(page)).not.toContainText("s3cret-netlabel")
  await expect(inspectPanel(page)).toContainText("com.docker.compose.project")

  // The filter narrows every section, and never finds a masked value.
  const filter = inspectPanel(page).getByLabel("Filter the inspect document")
  await filter.fill("s3cret")
  await expect(rail.getByRole("button", { name: /^Labels/ })).toHaveText(/^Labels0$/)
  await filter.fill("172.19.0.2")
  await rail.getByRole("button", { name: /^Containers/ }).click()
  await expect(inspectPanel(page).getByText("1 found")).toBeVisible()
  await expect(inspectPanel(page)).toContainText('"172.19.0.2/16"')

  await filter.fill("")
  await rail.getByRole("button", { name: /^Labels/ }).click()
  await inspectReveal.click()
  await expect(inspectPanel(page)).toContainText("s3cret-netlabel")
  await inspectPanel(page).getByRole("button", { name: "Hide" }).click()
  await expect(inspectPanel(page)).not.toContainText("s3cret-netlabel")

  await inspectReveal.click()
  await inspectSection(page).getByRole("button", { name: "Close" }).click()
  await expect(page).toHaveURL(/\?tab=configuration$/)
  await expect(inspectPanel(page)).toHaveCount(0)
  await expect(settingsReveal).toHaveText("Reveal 2")
  await expect(settings(page)).not.toContainText("s3cret-netlabel")

  await settingsReveal.click()
  await expect(settings(page)).toContainText("s3cret-netlabel")
  await page.evaluate(() => window.history.pushState(null, "", "?tab=inspect"))
  await expect(filter).toBeVisible()
  await expect(inspectReveal).toHaveText("Reveal 2")
  await expect(inspectPanel(page)).not.toContainText("s3cret-netlabel")
  await page.goBack()
  await expect(inspectPanel(page)).toHaveCount(0)
  await expect(settings(page)).not.toContainText("s3cret-netlabel")
})

test("Edit opens the compose file, for an administrator on a compose network only", async ({
  page,
}) => {
  await mockNetworkPage(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await openConfiguration(page, "shop_backend")
  const edit = pane(page).getByRole("link", { name: "Edit shop's compose file" })
  await expect(edit).toHaveText("Edit")
  await expect(edit).toHaveAttribute("href", "/docker/stacks/shop?tab=compose")
  await expect(edit).not.toHaveAttribute("target", /.+/)

  // A network made by hand cannot be changed in place: no Edit at all.
  await openConfiguration(page, "old-staging")
  await expect(pane(page).getByRole("link", { name: /Edit/ })).toHaveCount(0)
  await expect(pane(page).getByRole("button", { name: "Edit" })).toHaveCount(0)
})

test("a reader below admin sees the server's mask and no Reveal or Edit", async ({ page }) => {
  const backend = rawOf("shop_backend")!
  await mockNetworkPage(page, {
    session: readOnly,
    raw: {
      shop_backend: {
        ...backend,
        Options: { "com.example.password": "••• hidden" },
        Labels: { ...(backend.Labels as object), "app.token": "••• hidden" },
      },
    },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await openConfiguration(page, "shop_backend")
  await expect(section(page, "Driver options").getByText("••• hidden")).toBeVisible()
  await expect(pane(page).getByRole("button", { name: /^Reveal/ })).toHaveCount(0)
  await expect(pane(page).getByRole("link", { name: /Edit/ })).toHaveCount(0)
  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  await expect(inspectPanel(page).getByRole("button", { name: /^Reveal/ })).toHaveCount(0)
})

test("on a phone it is one pane and nothing scrolls sideways", async ({ page }) => {
  await mockNetworkPage(page, {
    stackConfig: { shop: { path: `/srv/shop/${"long".repeat(20)}.yml`, content: SHOP_COMPOSE } },
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await openConfiguration(page, "shop_backend")
  const sideways = () =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  await expect(section(page, "Compose")).toBeVisible()
  expect(
    await settings(page).evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  expect(await sideways()).toBeLessThanOrEqual(0)

  await inspectSection(page).getByRole("button", { name: "Inspect" }).click()
  // The rail of sections is a picker in the inspector's head.
  await expect(
    inspectPanel(page).getByRole("navigation", { name: "Sections of the inspect document" }),
  ).toBeHidden()
  await expect(inspectPanel(page).getByRole("combobox", { name: "Section" })).toBeVisible()
  await expect(inspectPanel(page).getByLabel("Filter the inspect document")).toBeVisible()
  expect(await sideways()).toBeLessThanOrEqual(0)
})
