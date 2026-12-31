import { grouped, timestamp } from "@/lib/format"
import type {
  Capability,
  Job,
  VMAction,
  VMInventory,
  VMMachine,
  VMProvider,
  VMSnapshot,
} from "@/lib/types"

// A detail response does not include the discovery probe for every provider.
const NAMES = new Map([
  ["libvirt", "Libvirt / KVM"],
  ["proxmox", "Proxmox VE"],
  ["virtualbox", "VirtualBox"],
  ["incus", "Incus"],
  ["lxd", "LXD"],
  ["multipass", "Multipass"],
  ["xen", "Xen"],
  ["vmware", "VMware Workstation"],
  ["standalone", "Hypervisor processes"],
  ["aws", "AWS EC2"],
  ["oci", "Oracle Cloud Infrastructure"],
  ["scaleway", "Scaleway"],
  ["upcloud", "UpCloud"],
  ["gce", "Google Compute Engine"],
  ["azure", "Microsoft Azure Virtual Machines"],
  ["digitalocean", "DigitalOcean Droplets"],
  ["hetzner", "Hetzner Cloud"],
  ["vultr", "Vultr"],
  ["linode", "Linode (Akamai)"],
])

export function snapshotTime(snapshot: VMSnapshot) {
  const when = snapshot.created
  return when && (Number.isNaN(Date.parse(when)) ? when : timestamp(when))
}

export function providerName(id: string) {
  return NAMES.get(id) ?? id
}

export function providerHref(id: string) {
  return `/vms/${encodeURIComponent(id)}`
}

export function validMachineRoute(provider: string, id: string) {
  return (
    /^[a-z][a-z0-9-]*$/.test(provider) &&
    !["setup", "install", "choices", "connection"].includes(id) &&
    /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}|~[a-zA-Z0-9_-]{1,2047})$/.test(id)
  )
}

export function machinePath(provider: string, id: string) {
  return `${providerHref(provider)}/${encodeURIComponent(id)}`
}

// A provider can recycle a VM ID between a fleet read and an action. Bind
// to a detail response only if it still describes the selected guest.
export function matchesVMTarget(vm: VMMachine, detail: VMMachine, action: VMAction) {
  return (
    !!detail?.targetToken &&
    vm.provider === detail.provider &&
    vm.id === detail.id &&
    vm.name === detail.name &&
    vm.project === detail.project &&
    vm.state === detail.state &&
    !!vm.cloud === !!detail.cloud &&
    (!vm.externalId || vm.externalId === detail.externalId) &&
    !!detail.actions?.includes(action)
  )
}

// Cloud route IDs also bind the account revision. Only the provider's
// public identifier belongs in confirmation dialogs, search or copy actions.
export function displayID(machine: VMMachine) {
  return machine.externalId || (machine.cloud ? undefined : machine.id)
}

export function machineHref(machine: VMMachine, fromProvider: boolean) {
  return machinePath(machine.provider, machine.id) + (fromProvider ? "?from=provider" : "")
}

export function createHref(provider?: string, source?: string) {
  if (!provider) return "/vms/new"
  const query = new URLSearchParams({ provider, step: source ? "settings" : "source" })
  if (source) query.set("source", source)
  return `/vms/new?${query}`
}

export const VM_STATES = {
  running: "Running",
  stopped: "Stopped",
  paused: "Paused",
  suspended: "Suspended",
  template: "Template",
  unknown: "Unknown",
} as const

export const VM_SORTS = {
  name: "Name",
  provider: "Provider",
  cpus: "Most CPUs",
  memoryMiB: "Most memory",
}

export const VM_FILTERS = { q: "", state: "all", sort: "name" }

const compare = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare

export function filterVMs(machines: VMMachine[], filters: typeof VM_FILTERS) {
  const query = filters.q.trim().toLowerCase()
  const state = Object.hasOwn(VM_STATES, filters.state) ? filters.state : "all"
  const sort = Object.hasOwn(VM_SORTS, filters.sort) ? filters.sort : "name"
  const counts = { running: 0, stopped: 0, paused: 0, suspended: 0, template: 0, unknown: 0 }
  const shown = machines.filter((vm) => {
    const haystack = [
      vm.name,
      displayID(vm),
      vm.project,
      vm.provider,
      providerName(vm.provider),
      vm.os,
      ...(vm.addresses ?? []),
      ...(vm.networks ?? []).flatMap((network) => network.addresses ?? []),
    ]
    if (query && !haystack.some((part) => part?.toLowerCase().includes(query))) return false
    counts[vm.state]++
    return state === "all" || vm.state === state
  })
  shown.sort((a, b) => {
    const first =
      sort === "provider"
        ? compare(providerName(a.provider), providerName(b.provider))
        : sort === "cpus" || sort === "memoryMiB"
          ? (b[sort] ?? 0) - (a[sort] ?? 0)
          : 0
    return (
      first || compare(a.name, b.name) || compare(a.provider, b.provider) || compare(a.id, b.id)
    )
  })
  return { shown, counts, state, sort, total: Object.values(counts).reduce((a, b) => a + b, 0) }
}

export function memorySize(mib: number) {
  return mib % 1024 === 0 ? `${grouped(mib / 1024)} GiB` : `${grouped(mib)} MiB`
}

export function diskSize(gib: number) {
  return gib < 1 ? `${grouped(Math.round(gib * 1024))} MiB` : `${grouped(gib)} GiB`
}

// Match the route's capability as well as the provider's current state. An
// unrecognised future action must not acquire a control by default.
const CAPABILITIES: Record<VMAction, Capability> = {
  start: "service.control",
  shutdown: "service.control",
  restart: "service.control",
  pause: "service.control",
  resume: "service.control",
  "force-stop": "destructive",
  delete: "destructive",
  undefine: "destructive",
  snapshot: "system.admin",
  restore: "destructive",
  "delete-snapshot": "destructive",
  resize: "system.admin",
  "enable-autostart": "system.admin",
  "disable-autostart": "system.admin",
  clone: "system.admin",
}

// Multipass exec may implicitly start a guest. A terminal-only account
// can still use an independently offered SSH login.
export function nativeVMConsole(vm: VMMachine, can: (c: Capability) => boolean) {
  return vm.provider === "multipass" && !can("service.control") ? undefined : vm.console
}

export function mayChangeVM(vm: VMMachine, action: VMAction, can: (c: Capability) => boolean) {
  return (
    Object.hasOwn(CAPABILITIES, action) &&
    !!vm.actions?.includes(action) &&
    (!vm.cloud || can("system.admin")) &&
    can(CAPABILITIES[action])
  )
}

export function canCreateVM(provider: VMProvider) {
  return (
    !provider.observations &&
    provider.status === "ready" &&
    (provider.create === "clone" || provider.create === "image" || provider.create === "cloud")
  )
}

export const PROVIDER_FILTERS = { providers: "", availability: "all" }

// Process observations can overlap a managed VM. They answer a separate
// question and must not inflate either the fleet or the provider totals.
export function fleetInventory(data: VMInventory) {
  const providers = data.providers.filter((provider) => !provider.observations)
  const observations = data.providers.find((provider) => provider.observations)
  const machines = data.machines.filter((machine) => machine.provider !== observations?.id)
  const ready = providers.filter((provider) => provider.status === "ready")
  const unavailable = providers.filter((provider) => provider.status === "unavailable")
  return {
    providers,
    observations,
    machines,
    ready,
    unavailable,
    other: data.machines.length - machines.length,
  }
}

export function filterProviders(providers: VMProvider[], filters: typeof PROVIDER_FILTERS) {
  const query = filters.providers.trim().toLowerCase()
  const matching = providers.filter((provider) =>
    [provider.id, provider.name, provider.scope, provider.tool].some((part) =>
      part?.toLowerCase().includes(query),
    ),
  )
  // A missing tool or an unconnected account is a setup choice. An
  // unreachable manager can hide guests that should be in the fleet.
  const counted = matching.filter((item) => !item.observations)
  const groups = {
    ready: counted.filter((item) => item.status === "ready"),
    setup: counted.filter((item) => item.status === "missing" || item.status === "disconnected"),
    unavailable: counted.filter((item) => item.status === "unavailable"),
  }
  const status = Object.hasOwn(groups, filters.availability)
    ? (filters.availability as keyof typeof groups)
    : "all"
  return {
    shown: status === "all" ? matching : groups[status],
    status,
    counts: {
      all: counted.length,
      ready: groups.ready.length,
      setup: groups.setup.length,
      unavailable: groups.unavailable.length,
    },
  }
}

export function creationJobs(all: Job[] | undefined, provider?: string) {
  if (!Array.isArray(all)) return []
  return all.filter((job) =>
    provider ? job.kind === `vms.create.${provider}` : job.kind.startsWith("vms.create."),
  )
}
