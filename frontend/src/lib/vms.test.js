import { expect, test } from "bun:test"
import {
  createHref,
  creationJobs,
  displayID,
  filterProviders,
  fleetInventory,
  validMachineRoute,
  diskSize,
  filterVMs,
  machineHref,
  matchesVMTarget,
  mayChangeVM,
  nativeVMConsole,
  memorySize,
  VM_FILTERS,
} from "./vms"
import {
  creationPlan,
  cloudSelection,
  imageError,
  newDraft,
  resourceErrors,
  snapshotNameError,
  vmNameError,
} from "./vms-create"

const incus = { id: "incus", status: "ready", create: "image" }
const proxmox = { id: "proxmox", status: "ready", create: "clone" }
const fleet = [
  {
    provider: "proxmox",
    id: "104",
    name: "worker10",
    state: "stopped",
    cpus: 8,
    actions: ["start", "clone", "delete", "snapshot"],
  },
  {
    provider: "incus",
    project: "staging",
    id: "worker2",
    name: "worker2",
    state: "running",
    cpus: 4,
    addresses: ["2001:db8::10"],
    os: "Debian 12",
  },
  { provider: "incus", id: "other", name: "worker10", state: "paused", memoryMiB: 1536 },
]
const plan = (provider, draft, step = "review") =>
  creationPlan(provider, fleet, { ...newDraft(provider.id), name: "worker-9", ...draft }, step)

test("filter VM names naturally, count only search matches and keep the original order intact", () => {
  const all = filterVMs(fleet, VM_FILTERS)
  expect(all.shown.map((vm) => vm.id)).toEqual(["worker2", "other", "104"])
  expect(fleet.map((vm) => vm.id)).toEqual(["104", "worker2", "other"])
  const subset = filterVMs(fleet, { q: "  WorKer10 ", state: "stopped", sort: "cpus" })
  expect(subset.shown).toEqual([fleet[0]])
  expect(subset.total).toBe(2)
  expect(subset.counts.paused).toBe(1)
  for (const q of ["STAGING", "db8::", "Debian 12"])
    expect(filterVMs(fleet, { ...VM_FILTERS, q }).shown).toEqual([fleet[1]])
  const vm = { ...fleet[1], networks: [{ addresses: ["10.42.0.9"] }] }
  expect(filterVMs([vm], { ...VM_FILTERS, q: "10.42" }).shown).toEqual([vm])
  expect(filterVMs(fleet, { ...VM_FILTERS, q: "Proxmox VE" }).shown).toEqual([fleet[0]])
  expect(filterVMs(fleet, { ...VM_FILTERS, sort: "memoryMiB" }).shown[0]).toBe(fleet[2])
  expect(filterVMs(fleet, { ...VM_FILTERS, sort: "cpus" }).shown[0]).toBe(fleet[0])
  expect(filterVMs(fleet, { state: "toString", q: "", sort: "constructor" })).toEqual(all)
})

test("links target a provider and its opaque ID, never a possibly duplicated machine name", () => {
  expect(machineHref(fleet[0], true)).toBe("/vms/proxmox/104?from=provider")
  expect(machineHref(fleet[2], false)).toBe("/vms/incus/other")
  expect(createHref()).toBe("/vms/new")
  expect(createHref("incus")).toBe("/vms/new?provider=incus&step=source")
  expect(createHref("libvirt", "disk&vm")).toBe(
    "/vms/new?provider=libvirt&step=settings&source=disk%26vm",
  )
  expect(memorySize(2048)).toBe("2 GiB")
  expect(memorySize(1536)).toBe("1,536 MiB")
  expect(diskSize(0.5)).toBe("512 MiB")
})

test("VM actions require both current provider support and the matching role", () => {
  const limited = (scope) => scope === "service.control"
  expect(mayChangeVM(fleet[0], "start", limited)).toBe(true)
  expect(mayChangeVM(fleet[0], "start", () => false)).toBe(false)
  for (const action of ["delete", "clone", "snapshot"])
    expect(mayChangeVM(fleet[0], action, limited)).toBe(false)
  expect(mayChangeVM(fleet[0], "pause", () => true)).toBe(false)
  expect(mayChangeVM(fleet[1], "pause", () => true)).toBe(false)
  expect(mayChangeVM({ actions: ["future"] }, "future", () => true)).toBe(false)
})

test("the Multipass shell needs permission to start the machine", () => {
  const vm = { provider: "multipass", console: "shell" }
  expect(nativeVMConsole(vm, () => false)).toBeUndefined()
  expect(nativeVMConsole(vm, (scope) => scope === "service.control")).toBe("shell")
  expect(nativeVMConsole({ ...vm, provider: "incus" }, () => false)).toBe("shell")
})

test("a detail read must still describe the selected VM and allow the intended operation", () => {
  const vm = { ...fleet[0], project: "default" }
  const detail = { ...vm, targetToken: "detail-token" }
  expect(matchesVMTarget(vm, detail, "clone")).toBe(true)
  for (const changed of [
    { targetToken: "" },
    { id: "105" },
    { provider: "libvirt" },
    { project: "other" },
    { name: "replacement" },
    { state: "running" },
    { actions: ["delete"] },
    { cloud: true },
  ])
    expect(matchesVMTarget(vm, { ...detail, ...changed }, "clone")).toBe(false)
  expect(matchesVMTarget({ ...vm, externalId: "i-01234" }, detail, "clone")).toBe(false)
})

test("a provider shows only its own creation history, including on reload", () => {
  const jobs = [
    { kind: "vms.create.incus" },
    { kind: "docker.compose.start" },
    { kind: "vms.create.incus2" },
  ]
  expect(creationJobs(jobs, "incus")).toEqual([jobs[0]])
  expect(creationJobs(jobs)).toEqual([jobs[0], jobs[2]])
  expect(creationJobs(undefined)).toEqual([])
})

test("the name and resource inputs keep the server bounds, including a single letter", () => {
  for (const name of ["a", "a-9", "a".repeat(63)]) expect(vmNameError(name)).toBeUndefined()
  for (const name of ["", "0", "a-", "one_two", "a/b", "a".repeat(64)])
    expect(vmNameError(name)).toBeTruthy()
  expect(snapshotNameError(fleet[0], "current")).toBeTruthy()
  expect(snapshotNameError(fleet[0], "z")).toBeTruthy()
  expect(snapshotNameError({ ...fleet[1], snapshots: [{ name: "old" }] }, "old")).toBeTruthy()
  expect(resourceErrors({ cpus: "128", memoryMiB: "524288" })).toEqual({
    cpus: undefined,
    memoryMiB: undefined,
  })
  for (const cpus of ["1e1", "0.5", "129", "0", "-2"])
    expect(resourceErrors({ cpus, memoryMiB: "512" }).cpus).toBeTruthy()
  for (const memoryMiB of ["511", "524289"])
    expect(resourceErrors({ cpus: "1", memoryMiB }).memoryMiB).toBeTruthy()
})

test("the fixed image sources reject alternate remotes, paths and blueprint names", () => {
  for (const alias of ["debian/12", "ubuntu/24.04/cloud"])
    expect(imageError("incus", alias)).toBeUndefined()
  for (const alias of [
    "local:evil",
    "debian/..",
    "debian/a..b",
    "debian/12/base",
    "https://host/image",
  ])
    expect(imageError("incus", alias)).toBeTruthy()
  expect(imageError("lxd", "noble")).toBeUndefined()
  expect(imageError("lxd", "ubuntu:24.04")).toBeTruthy()
  expect(imageError("multipass", "lts")).toBeUndefined()
  expect(imageError("multipass", "24.04")).toBeUndefined()
  expect(imageError("multipass", "docker")).toBeTruthy()
  expect(plan({ ...incus, id: "multipass" }, { name: "primary" }).at).toBe(2)
})

test("an invalid or stale draft can never jump to Review or choose another source", () => {
  expect(plan({ ...incus, status: "missing" }, {}).at).toBe(0)
  expect(plan(proxmox, { source: "other", vmid: "105" }).at).toBe(1)
  expect(plan(proxmox, { source: "104", vmid: "104" }).at).toBe(2)
  expect(plan(proxmox, { source: "104", vmid: "099" }).body).toBeUndefined()
  expect(plan(incus, { name: "" }).at).toBe(2)
  expect(plan(incus, { diskGiB: "4097" }).body).toBeUndefined()
  expect(plan(incus, {}, "source").at).toBe(1)
})

test("the request carries only fields that apply to this source", () => {
  expect(plan(incus, { vmid: "105" }).body).toEqual({
    name: "worker-9",
    source: "debian/12",
    cpus: 2,
    memoryMiB: 2048,
    diskGiB: 20,
  })
  expect(plan(proxmox, { source: "104", vmid: "105", memoryMiB: "0" }).body).toEqual({
    name: "worker-9",
    source: "104",
    vmid: 105,
  })
})

test("observations do not inflate provider readiness, guest totals or availability warnings", () => {
  const observation = { id: "standalone", observations: true, status: "ready" }
  const down = { id: "lxd", status: "unavailable" }
  const pending = { id: "aws", cloud: true, status: "disconnected" }
  const all = [incus, down, pending, observation]
  const inventory = fleetInventory({
    providers: all,
    machines: [fleet[1], { provider: "standalone", name: "other" }],
  })
  expect(inventory.observations).toBe(observation)
  expect(inventory.providers).toEqual([incus, down, pending])
  expect(inventory.ready).toEqual([incus])
  expect(inventory.unavailable).toEqual([down])
  expect(inventory.other).toBe(1)
  expect(inventory.machines).toEqual([fleet[1]])
  const setup = filterProviders(all, { providers: "", availability: "setup" })
  expect(setup.shown).toEqual([pending])
  expect(filterProviders(all, { providers: "", availability: "unavailable" }).shown).toEqual([down])
  expect(setup.counts).toEqual({ all: 3, ready: 1, setup: 1, unavailable: 1 })
  expect(filterProviders(all, { providers: "AWS", availability: "all" }).shown).toEqual([pending])
})

test("a cloud request uses only the current connection’s allowed fields and choices", () => {
  const provider = { id: "aws", cloud: true, status: "ready", create: "cloud", revision: "new" }
  const choices = {
    revision: "new",
    fields: [
      { key: "image", label: "Machine image" },
      { key: "size", label: "Instance type", options: [{ label: "Small", value: "t3.small" }] },
      { key: "key", label: "SSH key", optional: true },
    ],
  }
  const input = { size: "t3.small", image: "ami-test", key: "", extra: "discard" }
  const draft = { ...newDraft("aws"), source: "old", name: "edge" }
  expect(cloudSelection(provider, undefined, input).error).toBeTruthy()
  expect(cloudSelection(provider, { ...choices, revision: "old" }, input).error).toBeTruthy()
  expect(cloudSelection(provider, choices, { ...input, size: "retired" }).error).toContain(
    "Instance type",
  )
  expect(cloudSelection(provider, choices, { ...input, image: " " }).error).toContain(
    "Machine image",
  )
  expect(creationPlan(provider, [], draft, "review", choices, input).body).toEqual({
    name: "edge",
    source: "",
    revision: "new",
    options: { image: "ami-test", size: "t3.small" },
  })
  expect(
    creationPlan(provider, [], draft, "review", { ...choices, revision: "old" }, input).at,
  ).toBe(1)
  const cloudVM = {
    cloud: true,
    provider: "aws",
    name: "edge",
    state: "stopped",
    actions: ["start"],
    externalId: "i-public",
    id: "~private",
  }
  expect(mayChangeVM(cloudVM, "start", (cap) => cap === "service.control")).toBe(false)
  expect(mayChangeVM(cloudVM, "start", (cap) => cap === "system.admin")).toBe(false)
  expect(mayChangeVM(cloudVM, "start", () => true)).toBe(true)
  expect(displayID(cloudVM)).toBe("i-public")
  expect(displayID({ ...cloudVM, externalId: undefined })).toBeUndefined()
  expect(filterVMs([cloudVM], { ...VM_FILTERS, q: "i-public" }).shown).toEqual([cloudVM])
  expect(filterVMs([cloudVM], { ...VM_FILTERS, q: "private" }).shown).toEqual([])
})

test("Libvirt installs only advertised media, requires resources and never falls back to cloning", () => {
  const media = { id: "iso-debian", name: "debian.iso", network: "none" }
  const libvirt = { id: "libvirt", status: "ready", create: "clone", installMedia: [media] }
  const draft = { ...newDraft("libvirt"), name: "first", source: media.id }
  const install = creationPlan(libvirt, [], draft, "review")
  expect(install.media).toEqual(media)
  expect(install.body).toEqual({
    name: "first",
    source: "iso-debian",
    cpus: 2,
    memoryMiB: 2048,
    diskGiB: 20,
  })
  expect(creationPlan(libvirt, [], { ...draft, diskGiB: "1" }, "review").at).toBe(2)
  expect(creationPlan({ ...libvirt, installMedia: [] }, [], draft, "review").at).toBe(1)
  expect(
    creationPlan(libvirt, [], { ...draft, source: "/tmp/debian.iso" }, "review").body,
  ).toBeUndefined()
  const vm = { provider: "libvirt", id: "stopped", actions: ["clone"] }
  expect(creationPlan(libvirt, [vm], { ...draft, source: vm.id }, "review").body).toEqual({
    name: "first",
    source: "stopped",
  })
})

test("machine routes accept simple or opaque IDs and reject paths or traversal", () => {
  for (const id of ["ordinary.guest-1", "_99", "~abc-_A0", "~" + "m".repeat(1058)])
    expect(validMachineRoute("incus", id)).toBe(true)
  for (const id of [
    "",
    "~",
    "a/b",
    "..",
    ".",
    "%2Fanything",
    "a\\b",
    "setup",
    "install",
    "choices",
    "connection",
    "~" + "m".repeat(2048),
  ])
    expect(validMachineRoute("incus", id)).toBe(false)
  for (const provider of ["..", ".", "a/b"])
    expect(validMachineRoute(provider, "guest")).toBe(false)
})

test("a Linode name must be accepted before the draft can advance to review", () => {
  const provider = { id: "linode", cloud: true, status: "ready", create: "cloud", revision: "a" }
  const choices = { revision: "a", fields: [] }
  const plan = (name) =>
    creationPlan(provider, [], { ...newDraft("linode"), name }, "review", choices)
  for (const name of ["db", "a--b"]) {
    expect(plan(name).errors.name).toContain("Linode")
    expect(plan(name).at).toBe(2)
    expect(plan(name).body).toBeUndefined()
  }
  expect(plan("sql").body.name).toBe("sql")
})
