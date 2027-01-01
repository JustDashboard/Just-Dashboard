import type { Page } from "@playwright/test"
import type {
  Job,
  VMAction,
  VMCloudChoices,
  VMCreateRequest,
  VMInventory,
  VMMachine,
  VMProvider,
  VMSetup,
} from "../../src/lib/types"
import { currentDashboard } from "./current-dashboard"
import { iso, json, mockHost, now, user } from "./host-fixture"

export const INCUS_ID = "~ZGVmYXVsdC9hcGk"
export const AWS_ID = "~Y2xvdWQ"
const SNAPSHOT = { id: "before-upgrade", name: "before-upgrade", created: iso(now - 3600000) }

const hosted = [
  ["aws", "AWS EC2"],
  ["gce", "Google Compute Engine"],
  ["azure", "Microsoft Azure Virtual Machines"],
  ["oci", "Oracle Cloud Infrastructure"],
  ["scaleway", "Scaleway"],
  ["upcloud", "UpCloud"],
  ["digitalocean", "DigitalOcean Droplets"],
  ["hetzner", "Hetzner Cloud"],
  ["vultr", "Vultr"],
  ["linode", "Linode (Akamai)"],
]

const providers: VMProvider[] = [
  {
    id: "libvirt",
    name: "Libvirt / KVM",
    tool: "virsh",
    scope: "System connection",
    installMedia: [{ id: "iso-debian", name: "debian-12-amd64.iso", network: "default" }],
    status: "ready",
    create: "clone",
  },
  {
    id: "proxmox",
    name: "Proxmox VE",
    tool: "qm",
    scope: "Local node",
    status: "ready",
    create: "clone",
  },
  {
    id: "virtualbox",
    name: "VirtualBox",
    tool: "VBoxManage",
    scope: "Registered machines",
    status: "ready",
    create: "clone",
  },
  {
    id: "incus",
    name: "Incus",
    tool: "incus",
    scope: "All projects",
    status: "ready",
    create: "image",
  },
  {
    id: "lxd",
    name: "LXD",
    tool: "lxc",
    scope: "All projects",
    status: "unavailable",
    message: "The LXD daemon did not respond.",
  },
  {
    id: "multipass",
    name: "Multipass",
    tool: "multipass",
    scope: "Local instances",
    status: "missing",
  },
  { id: "xen", name: "Xen", tool: "xl", scope: "Active guests", status: "missing" },
  {
    id: "vmware",
    name: "VMware Workstation",
    tool: "vmrun",
    scope: "Registered machines",
    status: "missing",
  },
  {
    id: "standalone",
    name: "Hypervisor processes",
    tool: "",
    scope: "Read-only observations",
    status: "ready",
    observations: true,
  },
  ...hosted.map(([id, name]): VMProvider => ({
    id,
    name,
    tool: "",
    scope: id === "aws" ? "eu-west-1" : "Cloud account",
    cloud: true,
    connected: id === "aws",
    connectionDraft: "session-1",
    status: id === "aws" ? "ready" : "disconnected",
    create: "cloud",
    revision: id === "aws" ? "account-v1" : undefined,
    fields: [{ key: "token", label: "API token", secret: true }],
  })),
]

const machines: VMMachine[] = [
  {
    provider: "incus",
    id: INCUS_ID,
    externalId: "default/api",
    name: "api",
    project: "default",
    state: "running",
    cpus: 4,
    memoryMiB: 8192,
    diskGiB: 64,
    os: "Ubuntu 24.04",
    addresses: ["10.32.4.18"],
    ssh: ["10.32.4.18"],
    console: "shell",
    disks: [{ name: "root", format: "zfs", sizeGiB: 64 }],
    networks: [
      { name: "eth0", network: "incusbr0", mac: "02:00:00:0a:01:03", addresses: ["10.32.4.18"] },
    ],
    actions: [
      "pause",
      "restart",
      "shutdown",
      "force-stop",
      "snapshot",
      "delete-snapshot",
      "enable-autostart",
      "disable-autostart",
    ],
    snapshots: [SNAPSHOT],
  },
  {
    provider: "libvirt",
    id: "build",
    name: "build",
    state: "running",
    cpus: 8,
    memoryMiB: 16384,
    diskGiB: 128,
    os: "Fedora 42",
    console: "serial",
    autostart: true,
    disks: [{ name: "vda", format: "qcow2", sizeGiB: 128 }],
    actions: ["pause", "restart", "shutdown", "force-stop", "disable-autostart"],
  },
  {
    provider: "proxmox",
    id: "101",
    name: "base",
    state: "template",
    cpus: 2,
    memoryMiB: 4096,
    diskGiB: 32,
    os: "Debian 12",
    actions: ["clone"],
  },
  {
    provider: "proxmox",
    id: "102",
    name: "worker",
    state: "stopped",
    cpus: 4,
    memoryMiB: 4096,
    diskGiB: 80,
    os: "Debian 13",
    autostart: false,
    actions: [
      "start",
      "clone",
      "delete",
      "resize",
      "snapshot",
      "restore",
      "delete-snapshot",
      "enable-autostart",
    ],
    snapshots: [SNAPSHOT],
    disks: [{ name: "scsi0", format: "raw", sizeGiB: 80 }],
  },
  {
    provider: "virtualbox",
    id: "lab",
    name: "lab",
    state: "running",
    cpus: 2,
    memoryMiB: 2048,
    os: "Alpine Linux",
    addresses: ["192.168.56.11"],
    ssh: ["192.168.56.11"],
    actions: ["pause", "restart", "shutdown", "force-stop"],
  },
  {
    provider: "aws",
    cloud: true,
    id: AWS_ID,
    externalId: "i-0f008f000dbbf203a",
    project: "eu-west-1",
    name: "edge",
    state: "running",
    cpus: 2,
    memoryMiB: 2048,
    os: "Amazon Linux",
    addresses: ["192.0.2.25"],
    ssh: ["192.0.2.25"],
    actions: ["restart", "shutdown"],
  },
  {
    provider: "standalone",
    id: "qemu-771",
    name: "qemu-system-x86_64",
    state: "unknown",
    actions: [],
    note: "This observed process may also appear as a managed virtual machine.",
  },
]

const awsChoices: VMCloudChoices = {
  revision: "account-v1",
  fields: [
    {
      key: "imageId",
      label: "Amazon Machine Image (AMI) ID",
      placeholder: "ami-0123456789abcdef0",
    },
    {
      key: "instanceType",
      label: "On-Demand instance type",
      options: [
        { value: "t3.small", label: "t3.small · 2 vCPU · 2 GiB · x86_64" },
        { value: "t3.medium", label: "t3.medium · 2 vCPU · 4 GiB · x86_64" },
      ],
    },
    {
      key: "keyPairId",
      label: "EC2 key pair",
      options: [{ value: "key-0123456789abcdef0", label: "deploy" }],
    },
    {
      key: "subnetId",
      label: "Subnet",
      options: [{ value: "subnet-0123456789abcdef0", label: "eu-west-1a · 10.24.0.0/24" }],
    },
    {
      key: "securityGroupId",
      label: "Security group",
      options: [{ value: "sg-0123456789abcdef0", label: "web-inbound" }],
    },
    {
      key: "publicIPv4",
      label: "Public IPv4 address",
      options: [
        { value: "false", label: "Do not assign a public IPv4 address" },
        { value: "true", label: "Assign a public IPv4 address (billed separately)" },
      ],
    },
  ],
}

function apply(machine: VMMachine, action: VMAction, body: Record<string, unknown>) {
  const next = {
    start: "running",
    resume: "running",
    pause: "paused",
    shutdown: "stopped",
    "force-stop": "stopped",
  } as const
  if (
    action === "start" ||
    action === "resume" ||
    action === "pause" ||
    action === "shutdown" ||
    action === "force-stop"
  ) {
    machine.state = next[action]
    machine.actions =
      machine.state === "paused"
        ? ["resume", "force-stop"]
        : machine.state === "running"
          ? ["restart", "shutdown", "pause", "force-stop"]
          : ["start", "resize", "delete"]
  }
  if (action === "enable-autostart" || action === "disable-autostart") {
    machine.autostart = action === "enable-autostart"
    machine.actions = machine.actions.filter((item) => !item.endsWith("-autostart"))
    machine.actions.push(machine.autostart ? "disable-autostart" : "enable-autostart")
  }
  if (action === "snapshot") {
    const name = String(body.snapshot)
    machine.snapshots = [{ id: name, name, created: iso(now) }, ...(machine.snapshots ?? [])]
  }
  if (action === "delete-snapshot")
    machine.snapshots = machine.snapshots?.filter((item) => item.id !== body.snapshot)
  if (action === "resize") {
    machine.cpus = Number(body.cpus)
    machine.memoryMiB = Number(body.memoryMiB)
  }
}

function setup(provider: VMProvider): VMSetup {
  return {
    provider: provider.id,
    method: "manual",
    canInstall: false,
    reason: "Use the provider’s installation instructions.",
    toolDetected: provider.status !== "missing",
    kvm: true,
    packages: [],
    requirements: [],
    nextSteps: [],
    docsURL: "https://documentation.ubuntu.com/multipass/",
    command: "",
  }
}

function createdVM(provider: VMProvider, data: VMCreateRequest, inventory: VMInventory): VMMachine {
  const source =
    provider.create === "clone"
      ? inventory.machines.find(
          (machine) => machine.provider === provider.id && machine.id === data.source,
        )
      : undefined
  return {
    provider: provider.id,
    id: String(data.vmid ?? data.name),
    name: data.name,
    cloud: provider.cloud,
    state: source ? "stopped" : "running",
    os: source?.os ?? data.source,
    cpus: source?.cpus ?? data.cpus,
    memoryMiB: source?.memoryMiB ?? data.memoryMiB,
    diskGiB: source?.diskGiB ?? data.diskGiB,
    actions: source ? ["start", "delete"] : ["shutdown", "restart"],
  }
}

// Only detail reads issue a target. Its value changes when a name, state
// or snapshot changes, so a stale request is rejected by the mock too.
export function vmTarget(vm: VMMachine) {
  return (
    vm.targetToken ??
    Buffer.from(
      JSON.stringify([
        vm.provider,
        vm.id,
        vm.project,
        vm.name,
        vm.state,
        vm.cpus,
        vm.memoryMiB,
        vm.autostart,
        vm.snapshots,
      ]),
    ).toString("base64url")
  )
}

type RecordedRequest = { method: string; path: string; body: Record<string, unknown> }

// Mutable data per test so a provider can disappear, a guest can stop or a
// job can finish between polls, without sharing state between browser contexts.
export async function mockVMs(
  page: Page,
  { capabilities = user.capabilities }: { capabilities?: string[] } = {},
) {
  const admin = capabilities.includes("system.admin")
  const inventory: VMInventory = structuredClone({
    providers: providers.filter((provider) => admin || !provider.cloud),
    machines: machines.filter((machine) => admin || !machine.cloud),
  })
  const jobs: Job[] = []
  const requests: RecordedRequest[] = []
  const choices = structuredClone(awsChoices)
  await mockHost(page)
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice("/api/v1".length)
    const method = request.method()
    if (path === "/auth/session") return json(route, { ...user, capabilities })
    if (path === "/dashboard/update") return json(route, currentDashboard("0.10.4"))
    if (path === "/jobs/" || path === "/jobs") return json(route, jobs)
    if (path.startsWith("/jobs/")) {
      const job = jobs.find((item) => item.id === path.split("/")[2])
      if (job)
        return json(route, {
          job,
          lines: [
            {
              seq: 1,
              stream: "status",
              text: `Creation accepted for ${job.target}`,
              at: job.startedAt,
            },
          ],
        })
      return route.fallback()
    }
    if (!/^\/vms(?:\/|$)/.test(path)) return route.fallback()
    const body = request.postData() ? request.postDataJSON() : {}
    requests.push({ method, path, body })
    if (path === "/vms" || path === "/vms/") {
      const scope = new URL(request.url()).searchParams.get("provider")
      return json(route, {
        providers: inventory.providers.filter((item) => !scope || item.id === scope),
        machines: inventory.machines
          .filter((vm) => !scope || vm.provider === scope)
          .map((vm) => ({ ...vm, targetToken: undefined })),
      })
    }
    const [, , providerID, id, action] = path.split("/")
    const provider = inventory.providers.find((item) => item.id === providerID)
    const missing = () =>
      route.fulfill({
        status: 404,
        json: { error: { code: "vm_not_found", message: "The virtual machine was not found." } },
      })
    const changed = () =>
      route.fulfill({
        status: 409,
        json: {
          error: {
            code: "vm_changed",
            message: "The machine changed. Review the selected machine again.",
          },
        },
      })
    if (!provider) return missing()
    if (method === "GET" && id === "setup") return json(route, setup(provider))
    if (method === "GET" && id === "choices") return json(route, choices)
    if (method === "POST" && !id) {
      if (
        provider.create === "clone" &&
        !provider.installMedia?.some((image) => image.id === body.source)
      ) {
        const source = inventory.machines.find(
          (vm) => vm.provider === provider.id && vm.id === body.source,
        )
        if (!source?.actions.includes("clone") || vmTarget(source) !== body.sourceToken)
          return changed()
      }
      const job: Job = {
        id: `vm-job-${jobs.length + 1}`,
        kind: `vms.create.${providerID}`,
        title: "Create virtual machine",
        target: body.name,
        startedAt: iso(now),
        endedAt: iso(now + 1000),
        status: "succeeded",
        exitCode: 0,
        lines: 1,
      }
      jobs.unshift(job)
      inventory.machines.push(createdVM(provider, body, inventory))
      return route.fulfill({ status: 202, json: job })
    }
    const machine = inventory.machines.find(
      (item) => item.provider === providerID && item.id === id,
    )
    if (!machine) return missing()
    if (method === "GET" && !action)
      return json(route, { ...machine, targetToken: vmTarget(machine) })
    if (method === "POST" && body.targetToken !== vmTarget(machine)) return changed()
    if (method === "POST" && machine.actions.includes(action as VMAction)) {
      if (action === "undefine" || action === "delete")
        inventory.machines = inventory.machines.filter((item) => item !== machine)
      else apply(machine, action as VMAction, body)
      return json(route, { ok: true })
    }
    return route.fulfill({
      status: 409,
      json: { error: { code: "vm_conflict", message: "This action is unavailable." } },
    })
  })
  return { inventory, jobs, requests, choices }
}
