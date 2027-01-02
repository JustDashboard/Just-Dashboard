import { expect, test, type Locator, type Page } from "@playwright/test"
import { choosePageView, openPageViews } from "./page-views"
import { risen } from "./risen"
import { AWS_ID, INCUS_ID, mockVMs, vmTarget } from "./vms-fixture"
import { duringRefresh } from "./instant-fixture"

test.use({ viewport: { width: 1440, height: 900 } })

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true })
const menu = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true })
const dialog = (page: Page) => page.getByRole("dialog")
const input = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true })
const submit = (page: Page, label: string) =>
  dialog(page).getByRole("button", { name: label, exact: true }).click()
const choose = (page: Page, label: string) => choosePageView(page, new RegExp(`^${label}`))
const pageBody = (page: Page) => page.locator('[data-slot="page"]').last()

test("fleet counts managed VMs once and exposes process observations separately", async ({
  page,
}) => {
  await mockVMs(page)
  await page.goto("/vms")
  const list = page.getByRole("list", { name: "Virtual machines" })
  await expect(list.getByRole("link")).toHaveCount(6)
  await expect(list).not.toContainText("qemu-system")
  await expect(page.getByText("Some machines may be missing")).toBeVisible()
  await page.getByLabel("Search virtual machines").fill("10.32.")
  await expect(list.getByRole("link")).toHaveCount(1)
  await expect(link(page, "Open api on Incus in default")).toBeVisible()
  await page.getByLabel("Search virtual machines").fill("")
  await page.getByRole("button", { name: /^Stopped/ }).click()
  await expect(list.getByRole("link")).toHaveCount(1)
  await link(page, "Open worker on Proxmox VE").press("Enter")
  await expect(page).toHaveURL(/\/vms\/proxmox\/102$/)
  await expect(button(page, "Edit resources")).toBeVisible()
  await page.goBack()
  await expect(list.getByRole("link")).toHaveCount(1)
  await link(page, "View processes").click()
  await expect(page).toHaveURL(/\/vms\/standalone$/)
  await expect(page.getByRole("list", { name: "Detected processes" })).toContainText("qemu-system")
  await expect(link(page, "New VM")).toHaveCount(0)
  await page.getByRole("link", { name: /^Open qemu-system/ }).click()
  await expect(page.getByText("Read-only observation")).toBeVisible()
  await expect(button(page, "Open console")).toHaveCount(0)
})

test("find a provider by tool or availability, open its page and return to the directory", async ({
  page,
}) => {
  await page.clock.install()
  await mockVMs(page)
  await page.goto("/vms")
  await choose(page, "Providers")
  await expect(link(page, "Open AWS EC2")).toBeVisible()
  await expect(link(page, "Open Libvirt / KVM")).toBeVisible()
  // The pending search must reach history before a result can navigate.
  // Otherwise the delayed write can drop the router's pending transition.
  await page.clock.pauseAt(Date.now() + 2_000)
  await page.getByLabel("Search VM providers").fill("virsh")
  await expect(link(page, "Open AWS EC2")).toHaveCount(0)
  const provider = link(page, "Open Libvirt / KVM")
  await provider.focus()
  expect(new URL(page.url()).searchParams.get("providers")).toBe("virsh")
  await page.clock.resume()
  const scoped = page.waitForRequest((req) => {
    const url = new URL(req.url())
    return url.pathname === "/api/v1/vms" && url.searchParams.get("provider") === "libvirt"
  })
  await provider.click()
  await scoped
  await expect(link(page, "Open build on Libvirt / KVM")).toBeVisible()
  await expect(link(page, "Open api on Incus in default")).toHaveCount(0)
  await pageBody(page).getByRole("link", { name: "Providers", exact: true }).click()
  await expect(page.getByLabel("Search VM providers")).toHaveValue("virsh")
  await page.getByLabel("Search VM providers").fill("")
  await page.getByRole("button", { name: /^Set up/ }).click()
  await expect(link(page, "Open AWS EC2")).toHaveCount(0)
  await expect(link(page, "Open DigitalOcean Droplets")).toBeVisible()
  await expect(link(page, "Open LXD")).toHaveCount(0)
  await page.getByRole("button", { name: /^Unavailable/ }).click()
  await expect(link(page, "Open DigitalOcean Droplets")).toHaveCount(0)
  await expect(link(page, "Open LXD")).toBeVisible()
})

test("power changes use the selected guest, destructive changes wait for confirmation", async ({
  page,
}) => {
  const { requests } = await mockVMs(page)
  await page.goto(`/vms/incus/${INCUS_ID}`)
  await button(page, "More actions for api").click()
  await menu(page, "Pause").click()
  await button(page, "Resume").click()
  await expect(button(page, "Open console")).toBeVisible()
  await button(page, "More actions for api").click()
  await menu(page, "Force stop").click()
  await expect(dialog(page)).toContainText("unwritten data")
  await submit(page, "Cancel")
  const writes = () =>
    requests.filter((entry) => entry.method === "POST").map((entry) => entry.path)
  expect(writes()).toEqual([`/vms/incus/${INCUS_ID}/pause`, `/vms/incus/${INCUS_ID}/resume`])
  await button(page, "More actions for api").click()
  await menu(page, "Shut down").click()
  await submit(page, "Shut down")
  await expect(button(page, "Start")).toBeVisible()
  expect(writes().at(-1)).toBe(`/vms/incus/${INCUS_ID}/shutdown`)
  await button(page, "More actions for api").click()
  await menu(page, "Delete").click()
  await submit(page, "Delete")
  await expect(page).toHaveURL(/\/vms$/)
  await expect(link(page, "Open build on Libvirt / KVM")).toBeVisible()
  await expect(link(page, "Open api on Incus in default")).toHaveCount(0)
})

test("resize, boot policy and snapshots bind to the displayed VM and snapshot IDs", async ({
  page,
}) => {
  const { requests, inventory } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === "102")!
  guest.snapshots![0].noRestore = true
  guest.snapshots!.push({ id: "legacy", name: "unverified", noRestore: true, noDelete: true })
  const resizeTarget = vmTarget(guest)
  await page.goto("/vms/proxmox/102")
  await button(page, "Edit resources").click()
  await input(page, "CPUs").fill("0")
  await expect(button(page, "Save changes")).toBeDisabled()
  await input(page, "CPUs").fill("6")
  await input(page, "Memory (MiB)").fill("8192")
  await submit(page, "Save changes")
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByText("6 virtual CPUs")).toBeVisible()
  const bootTarget = vmTarget(guest)
  await button(page, "Change autostart").click()
  await menu(page, "Enable autostart").click()
  await expect(page.getByText("On", { exact: true })).toBeVisible()
  await choose(page, "Snapshots")
  await expect(page.getByText("unverified", { exact: true })).toBeVisible()
  await expect(button(page, "More actions for unverified")).toHaveCount(0)
  await button(page, "More actions for before-upgrade").click()
  await expect(menu(page, "Delete")).toBeVisible()
  await expect(menu(page, "Restore")).toHaveCount(0)
  await page.keyboard.press("Escape")
  const targetToken = vmTarget(guest)
  await button(page, "Create snapshot").click()
  await input(page, "Snapshot name").fill("current")
  await expect(button(page, "Create")).toBeDisabled()
  await input(page, "Snapshot name").fill("preflight")
  await submit(page, "Create")
  await button(page, "More actions for preflight").click()
  const snapshotTarget = vmTarget(guest)
  await menu(page, "Restore").click()
  await expect(dialog(page)).toContainText("Changes since this snapshot will be lost")
  await submit(page, "Restore")
  await button(page, "More actions for preflight").click()
  await menu(page, "Delete").click()
  await submit(page, "Delete")
  await expect(button(page, "More actions for preflight")).toHaveCount(0)
  expect(
    requests.filter(({ method }) => method === "POST").map(({ path, body }) => [path, body]),
  ).toEqual([
    ["/vms/proxmox/102/resize", { cpus: 6, memoryMiB: 8192, targetToken: resizeTarget }],
    ["/vms/proxmox/102/enable-autostart", { targetToken: bootTarget }],
    ["/vms/proxmox/102/snapshot", { snapshot: "preflight", targetToken }],
    ["/vms/proxmox/102/restore", { snapshot: "preflight", targetToken: snapshotTarget }],
    ["/vms/proxmox/102/delete-snapshot", { snapshot: "preflight", targetToken: snapshotTarget }],
  ])
})

test("fleet row changes verify the guest before confirming or starting", async ({ page }) => {
  const { requests, inventory } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === "102")!
  await page.goto("/vms")
  await button(page, "More actions for worker").click()
  guest.name = "replacement"
  await menu(page, "Delete").click()
  await expect(page.getByText(/machine or its available actions changed/)).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  expect(requests.filter((entry) => entry.method === "POST")).toHaveLength(0)

  await button(page, "More actions for replacement").click()
  const targetToken = vmTarget(guest)
  await menu(page, "Start").click()
  await expect
    .poll(() => requests.filter((entry) => entry.path.startsWith("/vms/proxmox/102")))
    .toEqual([
      { method: "GET", path: "/vms/proxmox/102", body: {} },
      { method: "GET", path: "/vms/proxmox/102", body: {} },
      { method: "POST", path: "/vms/proxmox/102/start", body: { targetToken } },
    ])
})

test("a polling refresh cannot change the target in an open confirmation", async ({ page }) => {
  await page.clock.install()
  const { requests, inventory } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === INCUS_ID)!
  const targetToken = vmTarget(guest)
  await page.goto(`/vms/incus/${INCUS_ID}`)
  await button(page, "More actions for api").click()
  await menu(page, "Force stop").click()
  await expect(dialog(page)).toContainText("unwritten data")
  guest.name = "replacement"
  await page.clock.fastForward(16_000)
  await expect(page.locator('[title="replacement"]').first()).toBeAttached()
  await submit(page, "Force stop")
  await expect(page.locator("body")).toContainText("Review the selected machine again.")
  await expect(dialog(page)).toContainText("api")
  expect(requests.filter((entry) => entry.method === "POST")).toEqual([
    { method: "POST", path: `/vms/incus/${INCUS_ID}/force-stop`, body: { targetToken } },
  ])
  expect(guest.state).toBe("running")
})

test("a verified clone works when bulk state is unavailable and review reads the source again", async ({
  page,
}) => {
  const { inventory, requests } = await mockVMs(page)
  const source = inventory.machines.find((vm) => vm.id === "build")!
  source.state = "stopped"
  source.actions = ["clone", "start"]
  await page.route("**/api/v1/vms", (route) =>
    route.fulfill({
      json: {
        providers: inventory.providers,
        machines: [{ ...source, state: "unknown", actions: [] }],
      },
    }),
  )
  await page.goto("/vms/libvirt/build")
  await button(page, "More actions for build").click()
  await menu(page, "Clone").click()
  await input(page, "Name").fill("new-build")
  const reads = () => requests.filter((entry) => entry.path === "/vms/libvirt/build").length
  expect(reads()).toBeGreaterThanOrEqual(2)
  const before = reads()
  await button(page, "Review").click()
  await expect(page.getByText("The clone starts powered off")).toBeVisible()
  expect(reads()).toBeGreaterThan(before)
  await expect(button(page, "Create VM")).toBeEnabled()
  expect(requests.some(({ method }) => method === "POST")).toBe(false)
})

test("same-named backups are distinct in the list and restore confirmation", async ({ page }) => {
  const { inventory, requests } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === "102")!
  guest.snapshots = [
    { id: "backup-a", name: "Automatic backup", created: "2026-09-12T01:00:00Z" },
    { id: "backup-b", name: "Automatic backup", created: "2026-09-13T01:00:00Z" },
  ]
  await page.goto("/vms/proxmox/102?tab=snapshots")
  await button(page, "More actions for Automatic backup (backup-b)").click()
  await menu(page, "Restore").click()
  await expect(dialog(page)).toContainText("Created")
  await expect(dialog(page)).toContainText("backup-b")
  await expect(dialog(page)).not.toContainText("backup-a")
  await submit(page, "Cancel")
  expect(requests.some(({ method }) => method === "POST")).toBe(false)
})

test("a replaced clone source cannot reach review with the prior selection", async ({ page }) => {
  const { requests, inventory } = await mockVMs(page)
  const template = inventory.machines.find((vm) => vm.id === "101")!
  await page.goto("/vms/new?provider=proxmox&step=settings&source=101")
  await input(page, "Name").fill("new-worker")
  await input(page, "VM ID").fill("104")
  template.name = "replacement"
  await button(page, "Review").click()
  await expect(page.getByText(/machine or its available actions changed/)).toBeVisible()
  await expect(button(page, "Create VM")).toBeDisabled()
  await expect(page.getByText("The clone starts powered off")).toHaveCount(0)
  expect(requests.some(({ method }) => method === "POST")).toBe(false)
})

test("an unverified guest stays readable without mutation or connection controls", async ({
  page,
}) => {
  const { inventory, requests } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === INCUS_ID)!
  guest.targetToken = ""
  await page.goto(`/vms/incus/${INCUS_ID}`)
  await expect(page.getByText("4 virtual CPUs")).toBeVisible()
  await expect(page.getByText(/provider could not verify this machine/)).toBeVisible()
  await expect(button(page, "Open console")).toHaveCount(0)
  await button(page, "More actions for api").click()
  await expect(menu(page, "Refresh")).toBeVisible()
  await expect(menu(page, "Force stop")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await choose(page, "Console")
  await expect(page.getByText("Console unavailable")).toBeVisible()
  await expect(button(page, "Connect")).toHaveCount(0)
  expect(requests.some(({ method }) => method === "POST")).toBe(false)
})

test("a read-only account can inspect details but cannot reveal cloud inventory, actions or consoles", async ({
  page,
}) => {
  const { requests } = await mockVMs(page, { capabilities: ["read"] })
  await page.goto("/vms")
  await expect(link(page, "Open worker on Proxmox VE")).toBeVisible()
  await expect(link(page, "Open edge on AWS EC2 in eu-west-1")).toHaveCount(0)
  await expect(link(page, "New VM")).toHaveCount(0)
  await page.goto("/vms/proxmox/102?tab=console")
  await expect(page.getByText("Configuration", { exact: true })).toBeVisible()
  await expect(button(page, "Start")).toHaveCount(0)
  await expect(button(page, "Edit resources")).toHaveCount(0)
  await openPageViews(page)
  await expect(page.getByRole("tab", { name: "Console" })).toHaveCount(0)
  await choose(page, "Snapshots")
  await expect(page.getByText("before-upgrade", { exact: true })).toBeVisible()
  await expect(button(page, "Create snapshot")).toHaveCount(0)
  await expect(button(page, "More actions for before-upgrade")).toHaveCount(0)
  await page.goto("/vms/new")
  await expect(page.getByText(/Creating virtual machines needs? an administrator/)).toBeVisible()
  expect(requests.some((entry) => entry.method !== "GET")).toBe(false)
})

test("a container-only server still lists its guests but offers no VM launch", async ({ page }) => {
  const { inventory } = await mockVMs(page)
  const incus = inventory.providers.find((item) => item.id === "incus")!
  delete incus.create
  incus.message = "The local service does not report a QEMU driver. Check KVM access."
  await page.goto("/vms/incus")
  await expect(link(page, "Open api on Incus in default")).toBeVisible()
  await expect(page.getByText("VM creation is unavailable")).toBeVisible()
  await expect(page.getByText(incus.message)).toBeVisible()
  await expect(link(page, "New VM")).toHaveCount(0)
  await page.goto("/vms/new?provider=incus")
  await expect(button(page, "Use Proxmox VE")).toBeVisible()
  await expect(button(page, "Use Incus")).toHaveCount(0)
  await expect(input(page, "Image alias")).toHaveCount(0)
})

test("image creation validates the draft, keeps it on Back and opens the resulting job once", async ({
  page,
}) => {
  const { requests } = await mockVMs(page)
  await page.goto("/vms")
  await link(page, "New VM").click()
  await button(page, "Use Incus").click()
  await input(page, "Image alias").fill("https://example.test/image")
  await button(page, "Continue").click()
  await expect(page.getByText(/Enter an image alias/)).toBeVisible()
  await input(page, "Image alias").fill("ubuntu/24.04/cloud")
  await button(page, "Continue").click()
  await input(page, "Name").fill("worker-2")
  await input(page, "CPUs").fill("4")
  await input(page, "Memory (MiB)").fill("4096")
  await input(page, "Disk (GiB)").fill("40")
  await button(page, "Review").click()
  await expect(page.getByText("The machine starts immediately")).toBeVisible()
  await button(page, "Back").click()
  await expect(input(page, "Name")).toHaveValue("worker-2")
  await button(page, "Review").click()
  await button(page, "Create VM").click()
  await expect(page).toHaveURL(/\/vms\/incus\?job=vm-job-1/)
  await expect(page.getByText("Creation accepted for worker-2")).toBeVisible()
  await page.reload()
  await expect(link(page, "Open worker-2 on Incus")).toBeVisible()
  expect(requests.filter((entry) => entry.method === "POST")).toEqual([
    {
      path: "/vms/incus",
      method: "POST",
      body: {
        name: "worker-2",
        source: "ubuntu/24.04/cloud",
        cpus: 4,
        memoryMiB: 4096,
        diskGiB: 40,
      },
    },
  ])
})

test("clone creation uses the selected template and rejects duplicate Proxmox IDs", async ({
  page,
}) => {
  const { requests, inventory } = await mockVMs(page)
  const template = inventory.machines.find((vm) => vm.id === "101")!
  await page.goto("/vms/proxmox")
  await link(page, "New VM").click()
  await button(page, "Clone base").click()
  await input(page, "Name").fill("batch")
  await input(page, "VM ID").fill("102")
  await button(page, "Review").click()
  await expect(page.getByText("This VM ID is already in use.")).toBeVisible()
  await input(page, "VM ID").fill("103")
  await button(page, "Review").click()
  await expect(page.getByText("The clone starts powered off")).toBeVisible()
  expect(requests.some(({ path, method }) => path === "/vms/proxmox/101" && method === "GET")).toBe(
    true,
  )
  await button(page, "Create VM").click()
  await expect(link(page, "Open batch on Proxmox VE")).toBeVisible()
  expect(requests.find((entry) => entry.method === "POST")?.body).toEqual({
    name: "batch",
    source: "101",
    sourceToken: vmTarget(template),
    vmid: 103,
  })
})

test("an empty Libvirt server can create its first machine using a staged ISO", async ({
  page,
}) => {
  const { inventory, requests } = await mockVMs(page)
  inventory.machines = inventory.machines.filter((vm) => vm.provider !== "libvirt")
  await page.goto("/vms/libvirt")
  await link(page, "New VM").click()
  await button(page, "Install from debian-12-amd64.iso").click()
  await input(page, "Name").fill("first")
  await input(page, "Disk (GiB)").fill("30")
  await button(page, "Review").click()
  await expect(page.getByText("Default network (NAT)")).toBeVisible()
  await expect(page.getByText(/Open the serial console/)).toBeVisible()
  await button(page, "Create VM").click()
  await expect(link(page, "Open first on Libvirt / KVM")).toBeVisible()
  expect(requests.find((entry) => entry.method === "POST")?.body).toEqual({
    name: "first",
    source: "iso-debian",
    cpus: 2,
    memoryMiB: 2048,
    diskGiB: 30,
  })
})

test("Libvirt graphical boot and serial boot select different approved media", async ({ page }) => {
  const { inventory, requests } = await mockVMs(page)
  const provider = inventory.providers.find((item) => item.id === "libvirt")!
  provider.installMedia!.push({ ...provider.installMedia![0], id: "iso-vnc", display: "vnc" })
  await page.goto("/vms/new?provider=libvirt&step=source")
  await expect(button(page, "Install from debian-12-amd64.iso")).toBeVisible()
  await button(page, "Boot debian-12-amd64.iso with a graphical display").click()
  await expect(page.getByText("Graphical display", { exact: true })).toBeVisible()
  await input(page, "Name").fill("graphical")
  await button(page, "Review").click()
  await expect(page.getByText(/without opening a network port/)).toBeVisible()
  await button(page, "Create VM").click()
  await expect(link(page, "Open graphical on Libvirt / KVM")).toBeVisible()
  expect(requests.find((entry) => entry.method === "POST")?.body).toEqual({
    name: "graphical",
    source: "iso-vnc",
    cpus: 2,
    memoryMiB: 2048,
    diskGiB: 20,
  })
})

test("cloud creation reviews the provider labels, billing and account revision", async ({
  page,
}) => {
  test.setTimeout(60_000)
  const { requests } = await mockVMs(page)
  await page.goto("/vms/new?provider=aws&step=source")
  await input(page, "Amazon Machine Image (AMI) ID").fill("ami-0123456789abcdef0")
  for (const [field, option] of [
    ["On-Demand instance type", "t3.small"],
    ["EC2 key pair", "deploy"],
    ["Subnet", "eu-west-1a"],
    ["Security group", "web-inbound"],
    ["Public IPv4 address", "Do not assign"],
  ]) {
    await page.getByRole("combobox", { name: field }).click()
    await page.getByRole("option", { name: option }).click()
  }
  await button(page, "Continue").click()
  await input(page, "Name").fill("web-node")
  await button(page, "Review").click()
  await expect(page.getByText("t3.small · 2 vCPU · 2 GiB · x86_64")).toBeVisible()
  await expect(page.getByText("This creates billable cloud resources")).toBeVisible()
  await button(page, "Create VM").click()
  await expect(page).toHaveURL(/\/vms\/aws\?job=/)
  expect(requests.find((entry) => entry.method === "POST")?.body).toEqual({
    name: "web-node",
    source: "",
    revision: "account-v1",
    options: {
      imageId: "ami-0123456789abcdef0",
      instanceType: "t3.small",
      keyPairId: "key-0123456789abcdef0",
      subnetId: "subnet-0123456789abcdef0",
      securityGroupId: "sg-0123456789abcdef0",
      publicIPv4: "false",
    },
  })
})

test("cloud start shows the public ID, confirms charges and avoids an accidental request", async ({
  page,
}) => {
  const { inventory, requests } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === AWS_ID)!
  guest.actions = ["start", "delete"]
  guest.state = "stopped"
  // A server without OpenSSH can still offer a key-authenticated session.
  guest.keySSH = guest.ssh
  guest.ssh = undefined
  await page.goto(`/vms/aws/${AWS_ID}`)
  await expect(pageBody(page)).toContainText(guest.externalId!)
  await expect(pageBody(page)).not.toContainText(AWS_ID)
  await button(page, "Start").click()
  await expect(dialog(page)).toContainText("may charge your account")
  await submit(page, "Cancel")
  expect(requests.some((entry) => entry.method === "POST")).toBe(false)
  await button(page, "Start").click()
  await submit(page, "Start")
  await expect(button(page, "Open console")).toBeVisible()
})

test("running creation blocks only its own provider, even on a deep link", async ({ page }) => {
  const { jobs } = await mockVMs(page)
  jobs.push({
    id: "creating",
    kind: "vms.create.incus",
    status: "running",
    title: "Create virtual machine",
    target: "worker-3",
    startedAt: new Date().toISOString(),
    lines: 0,
    exitCode: 0,
  })
  await page.goto("/vms/new?provider=incus&step=source")
  await expect(link(page, "View progress")).toBeVisible()
  await expect(button(page, "Continue")).toHaveCount(0)
  await button(page, "Back").click()
  await button(page, "Use Proxmox VE").click()
  await expect(button(page, "Clone base")).toBeVisible()

  const stops: string[] = []
  await page.route("**/api/v1/jobs/creating/cancel", (route) => {
    stops.push(route.request().method())
    return route.fulfill({ status: 204 })
  })
  await page.goto("/vms/incus?job=creating")
  await button(page, "Stop").click()
  await expect(dialog(page)).toContainText("worker-3")
  await expect(dialog(page)).toContainText("ongoing charges")
  await duringRefresh(page, "/jobs/", async () => {
    await expect(dialog(page)).toContainText("worker-3")
    await expect(dialog(page).getByRole("button", { name: "Stop job" })).toBeVisible()
  })
  await submit(page, "Cancel")
  expect(stops).toEqual([])
  await button(page, "Stop").click()
  await submit(page, "Stop job")
  await expect.poll(() => stops).toEqual(["POST"])
})

// A locator tap or a trial click would scroll the field into view and hide an overlap.
async function expectExposedInput(input: Locator) {
  await expect
    .poll(() =>
      input.evaluate(async (field) => {
        await new Promise(requestAnimationFrame)
        const box = field.getBoundingClientRect()
        const x = box.left + box.width / 2
        return [box.top + 1, box.bottom - 1].every((y) => document.elementFromPoint(x, y) === field)
      }),
    )
    .toBe(true)
}

test.describe("phone VM pages", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test("the image alias stays clear of the commands on a landscape phone", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 })
    const { requests } = await mockVMs(page)
    await page.goto("/vms/new?provider=incus&step=source")
    const alias = input(page, "Image alias")
    await expect(alias).toBeVisible()
    await risen(page)
    await expectExposedInput(alias)
    const box = (await alias.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await expect(alias).toBeFocused()
    await alias.fill("ubuntu/24.04/cloud")
    await expectExposedInput(alias)
    await button(page, "Continue").tap()
    const name = input(page, "Name")
    await expect(name).toBeVisible()
    await risen(page)
    await expectExposedInput(name)
    const nextBox = (await name.boundingBox())!
    await page.touchscreen.tap(nextBox.x + nextBox.width / 2, nextBox.y + 5)
    await expect(name).toBeFocused()
    await page.goBack()
    await expect(alias).toHaveValue("ubuntu/24.04/cloud")
    await expect(alias).toBeFocused()
    await risen(page)
    await expectExposedInput(alias)
    expect(requests.some(({ method }) => method === "POST")).toBe(false)
  })

  for (const [width, height] of [
    [812, 375],
    [844, 390],
    [915, 412],
  ]) {
    test(`Back keeps the restored VM name clear of the commands at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      const { requests } = await mockVMs(page)
      await page.goto("/vms/new")
      await button(page, "Use Incus").tap()
      await button(page, "Continue").tap()
      const name = input(page, "Name")
      await name.fill("fleet-check")
      await button(page, "Review").tap()
      await expect(button(page, "Create VM")).toBeEnabled()
      await page.goBack()
      await expect(name).toHaveValue("fleet-check")
      await expect(name).toBeFocused()
      await risen(page)

      await expectExposedInput(name)
      expect(requests.some(({ method }) => method === "POST")).toBe(false)
    })
  }

  test("list, details and creation stay within the screen, with drafts restored by browser Back", async ({
    page,
  }) => {
    const { inventory } = await mockVMs(page)
    const vm = inventory.machines.find((machine) => machine.id === INCUS_ID)!
    vm.addresses = ["2001:db8:1111:2222:3333:4444:5555:6666"]
    const fit = async () => {
      await risen(page)
      expect(
        await pageBody(page).evaluate((root) => root.scrollWidth - root.clientWidth),
      ).toBeLessThanOrEqual(1)
    }
    await page.goto("/vms")
    await expect(link(page, "Open api on Incus in default")).toBeVisible()
    await fit()
    await link(page, "Open api on Incus in default").tap()
    await expect(page.getByText("Resources", { exact: true })).toBeVisible()
    await fit()
    await choose(page, "Snapshots")
    await expect(button(page, "Create snapshot")).toBeVisible()
    await fit()
    await page.goto("/vms/new")
    await button(page, "Use Incus").tap()
    await button(page, "Continue").tap()
    await input(page, "Name").fill("tablet")
    await button(page, "Review").tap()
    await expect(page.getByText("The machine starts immediately")).toBeVisible()
    await fit()
    await page.goBack()
    await expect(input(page, "Name")).toHaveValue("tablet")
    await page.setViewportSize({ width: 320, height: 700 })
    await fit()
    await page.setViewportSize({ width: 844, height: 390 })
    await fit()
  })
})

for (const view of ["overview", "snapshots"]) {
  test(`guest ${view} keeps row targets inside its scrolling pane`, async ({ page }) => {
    await mockVMs(page)
    await page.goto(`/vms/incus/${INCUS_ID}?tab=${view}`)
    const pane = page.getByRole("tabpanel")
    if (view === "overview") {
      await expect(pane.getByText("Resources", { exact: true })).toBeVisible()
    } else {
      await expect(button(page, "Create snapshot")).toBeVisible()
    }

    // The frame itself can fit while the panel scrolls sideways by the row's margin.
    for (const width of [1440, 844, 390, 320]) {
      await page.setViewportSize({ width, height: width === 844 ? 390 : 844 })
      if (width === 320) {
        await page.addStyleTag({ content: "html { font-size: 200% !important }" })
      }
      await risen(page)
      const overflow = await pane.evaluate((el) => el.scrollWidth - el.clientWidth)
      expect.soft(overflow, `${view} at ${width}px`).toBeLessThanOrEqual(1)
    }
  })
}

// A narrow fleet row should leave secondary facts off whole instead of
// truncating the provider, project, image and address all at once.
test.describe("VM layouts", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 700 } })
  test("provider setup, resource readings and installer review fit a narrow phone", async ({
    page,
  }) => {
    const { inventory } = await mockVMs(page)
    const uuid = "a18ff8a1-133f-427d-987c-36452db6c7e3"
    inventory.machines.find((vm) => vm.provider === "libvirt" && vm.id === "build")!.externalId =
      uuid
    const shots = process.env.JD_VM_SHOTS
    if (shots) test.slow()
    const fit = async (name: string) => {
      await risen(page)
      const bounds = await pageBody(page).evaluate((root) => ({
        width: root.scrollWidth - root.clientWidth,
        outside: Array.from(root.querySelectorAll<HTMLElement>("button,a,input,select"))
          .filter((item) => {
            if (!item.offsetWidth || item.closest('[aria-hidden="true"],[hidden],[inert]'))
              return false
            const rect = item.getBoundingClientRect()
            return rect.left < -1 || rect.right > window.innerWidth + 1
          })
          .map((item) => item.getAttribute("aria-label") || item.textContent),
      }))
      expect(bounds.width, name).toBeLessThanOrEqual(1)
      expect(bounds.outside, name).toEqual([])
      if (shots) await page.screenshot({ path: `${shots}/${name}-320.png`, animations: "disabled" })
    }
    await page.goto("/vms")
    await expect(link(page, "Open worker on Proxmox VE")).toBeVisible()
    await fit("fleet")
    const provider = page
      .getByRole("list", { name: "Virtual machines" })
      .locator('[data-slot="fact"]')
      .first()
    await expect(provider).toHaveText("Incus")
    expect(
      await provider.evaluate((fact) => fact.scrollWidth - fact.clientWidth),
    ).toBeLessThanOrEqual(1)
    await button(page, "More actions for Virtual machines").tap()
    await menu(page, "View providers").tap()
    await expect(link(page, "Open Libvirt / KVM")).toBeVisible()
    await fit("providers")
    await link(page, "Open Libvirt / KVM").tap()
    await expect(link(page, "Open build on Libvirt / KVM")).toBeVisible()
    await fit("provider")
    await link(page, "Open build on Libvirt / KVM").tap()
    await expect(page.getByText("Resources", { exact: true })).toBeVisible()
    await fit("detail")
    // A UUID and its copy action used to leave room for only “Mach…” on a phone.
    for (const value of ["Machine ID", uuid]) {
      const text = page.getByText(value, { exact: true })
      await expect(text).toBeVisible()
      expect(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    await page.goto("/vms/new")
    await expect(button(page, "Use Libvirt / KVM")).toBeVisible()
    await fit("create")
    await button(page, "Use Libvirt / KVM").tap()
    await expect(button(page, "Install from debian-12-amd64.iso")).toBeVisible()
    await fit("installers")
    await button(page, "Install from debian-12-amd64.iso").tap()
    await input(page, "Name").fill("debian-test")
    await fit("settings")
    await button(page, "Review").tap()
    await expect(page.getByText("The Linux installer starts immediately")).toBeVisible()
    await fit("review")
  })
})

// Keep the summary above the final command in view when advancing from a
// scrolled settings form. A tall phone keyboard must not hide earlier steps.
test.describe("VM accessibility", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 780 } })
  test("at double text size the VM detail fits and creation opens at the review heading", async ({
    page,
  }) => {
    await mockVMs(page)
    const enlarge = async () => {
      await page.addStyleTag({ content: "html { font-size: 200% !important }" })
      await page.evaluate(() => document.fonts.ready)
      await risen(page)
    }
    const fits = async () => {
      expect(
        await pageBody(page).evaluate((root) => root.scrollWidth - root.clientWidth),
      ).toBeLessThanOrEqual(1)
    }
    await page.goto("/vms/libvirt/build")
    await expect(page.getByText("Resources", { exact: true })).toBeVisible()
    await enlarge()
    await fits()
    await page.goto("/vms/new")
    const choice = button(page, "Use Libvirt / KVM")
    await expect(choice).toBeVisible()
    await enlarge()
    await fits()
    expect(await choice.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await choice.tap()
    await button(page, "Install from debian-12-amd64.iso").tap()
    await input(page, "Name").fill("debian-test")
    await button(page, "Review").tap()
    const review = page.getByRole("heading", { level: 1, name: "Create this virtual machine?" })
    await expect(review).toBeInViewport()
    await expect(review.locator("span")).toBeFocused()
    await fits()
    await button(page, "Back").tap()
    await expect(input(page, "Name")).toHaveValue("debian-test")
  })
})

test("refreshing guest addresses pins the SSH draft until explicit reselection", async ({
  page,
}) => {
  test.setTimeout(60_000)
  // Three independent detail refreshes must each settle before the next selection.
  test.slow()
  const { inventory } = await mockVMs(page)
  const guest = inventory.machines.find((vm) => vm.id === INCUS_ID)!
  const first = "10.32.4.18"
  const other = "10.32.4.19"
  guest.keySSH = guest.ssh = [first, other]
  await page.goto(`/vms/incus/${INCUS_ID}?tab=console`)
  const selectMethod = (label: string) => pageBody(page).getByText(label, { exact: true }).click()
  const address = page.getByRole("combobox", { name: "Guest address" })
  const username = input(page, "SSH username")
  const fingerprint = input(page, "Guest host fingerprint")
  const passphrase = page.locator("#vm-key-passphrase")
  const connect = button(page, "Connect with SSH")
  const ready = page.getByText("Document ready", { exact: true })
  await selectMethod("SSH")
  await selectMethod("Private key")
  await username.fill("ubuntu")
  await fingerprint.fill("SHA256:" + "A".repeat(43))
  await page.getByLabel("Choose SSH private key file").setInputFiles({
    name: "fixture.pem",
    mimeType: "text/plain",
    buffer: Buffer.from("test only, no credentials"),
  })
  await passphrase.fill("test passphrase")
  await expect(connect).toBeEnabled()

  const refresh = async (addresses: string[]) => {
    await button(page, `More actions for ${guest.name}`).click()
    guest.ssh = guest.keySSH = addresses
    // Wait for a rendered detail response before checking an unchanged IP.
    const updatedOS = `${guest.os ?? "Linux"}-updated`
    guest.os = updatedOS
    await menu(page, "Refresh").click()
    await expect(pageBody(page).getByText(updatedOS, { exact: true }).first()).toBeAttached()
  }
  await refresh([other, first])
  await expect(address).toHaveText(first)
  await expect(username).toHaveValue("ubuntu")
  await expect(ready).toBeVisible()
  await expect(connect).toBeEnabled()

  await refresh([other])
  await expect(page.getByText(/selected address or login method changed/)).toBeVisible()
  await expect(connect).toHaveCount(0)
  await address.click()
  await page.getByRole("option", { name: other }).click()
  await selectMethod("Private key")
  await expect(username).toHaveValue("")
  await expect(fingerprint).toHaveValue("")
  await expect(passphrase).toHaveValue("")
  await expect(ready).toHaveCount(0)
  await expect(connect).toBeDisabled()

  await refresh([])
  await expect(page.getByText(/Available connections changed/)).toBeVisible()
  await expect(connect).toHaveCount(0)
  await expect(button(page, "Connect")).toHaveCount(0)
  await selectMethod("Guest shell")
  await expect(button(page, "Connect")).toBeVisible()
})

test("disabled dashboard consoles keep ISO preparation available with host instructions", async ({
  page,
}) => {
  const { inventory } = await mockVMs(page)
  const provider = inventory.providers.find((item) => item.id === "libvirt")!
  provider.consoleDisabled = true
  await page.goto("/vms/new?provider=libvirt&step=source")
  await expect(page.getByText("A host console is required")).toBeVisible()
  await button(page, "Install from debian-12-amd64.iso").click()
  await input(page, "Name").fill("native-console")
  await button(page, "Review").click()
  await expect(page.getByText(/Use virsh console on the server/)).toBeVisible()
  await expect(page.getByText(/Open the serial console/)).toHaveCount(0)
})
