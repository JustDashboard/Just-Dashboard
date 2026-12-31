import { grouped } from "@/lib/format"
import type { VMCloudChoices, VMCreateRequest, VMMachine, VMProvider } from "@/lib/types"
import { canCreateVM } from "@/lib/vms"

export const VM_STEPS = [
  { key: "provider", label: "Provider" },
  { key: "source", label: "Source" },
  { key: "settings", label: "Settings" },
  { key: "review", label: "Review" },
]

export type ResourceFields = { cpus: string; memoryMiB: string }
export type VMDraft = ResourceFields & {
  name: string
  vmid: string
  diskGiB: string
  source: string
}

export function newDraft(provider: string): VMDraft {
  return {
    name: "",
    vmid: "",
    cpus: "2",
    memoryMiB: "2048",
    diskGiB: "20",
    source:
      provider === "multipass"
        ? "lts"
        : provider === "lxd"
          ? "24.04"
          : provider === "incus"
            ? "debian/12"
            : "",
  }
}

export function vmNameError(name: string) {
  if (!/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name))
    return "Start with a lowercase letter. Use up to 63 lowercase letters, digits or hyphens and end with a letter or digit."
}

export function snapshotNameError(vm: VMMachine, name: string) {
  if (vm.provider === "proxmox" && (name === "current" || name.length < 2 || name.length > 40))
    return "Use 2 to 40 characters. Proxmox reserves the name current."
  if (vm.snapshots?.some((snapshot) => snapshot.name === name))
    return "A snapshot already has this name."
  return vmNameError(name)
}

export function imageError(provider: string, alias: string) {
  if (provider === "incus") {
    if (
      !/^[a-z][a-z0-9-]{0,30}\/[a-z0-9][a-z0-9.-]{0,30}(?:\/cloud)?$/.test(alias) ||
      alias.includes("..")
    )
      return "Enter an image alias such as debian/12 or ubuntu/24.04/cloud."
  } else if (provider === "lxd") {
    if (!/^(?:[a-z][a-z0-9-]{0,30}|[0-9]{2}\.(?:04|10))$/.test(alias))
      return "Enter an Ubuntu release or codename, such as 24.04 or noble."
  } else if (provider === "multipass") {
    if (!/^(?:lts|[0-9]{2}\.(?:04|10))$/.test(alias))
      return "Enter lts or an Ubuntu release such as 24.04."
  } else if (!alias) return "Enter an image alias."
}

export function resourceError(value: string, min: number, max: number) {
  if (!/^[0-9]+$/.test(value) || Number(value) < min || Number(value) > max)
    return `Enter a whole number from ${grouped(min)} to ${grouped(max)}.`
}

export function resourceErrors(draft: ResourceFields) {
  return {
    cpus: resourceError(draft.cpus, 1, 128),
    memoryMiB: resourceError(draft.memoryMiB, 512, 524288),
  }
}

export function cloneSources(provider: VMProvider, machines: VMMachine[]) {
  return machines.filter((vm) => vm.provider === provider.id && vm.actions?.includes("clone"))
}

// Selections belong to a particular cloud account. Forward only fields the
// provider currently advertises, including only live options for pickers.
export function cloudSelection(
  provider: VMProvider,
  choices: VMCloudChoices | undefined,
  values: Record<string, string>,
) {
  if (!choices || !provider.revision || provider.revision !== choices.revision) {
    return { error: "Reload choices for the current cloud account." }
  }
  const options: [string, string][] = []
  for (const field of choices.fields) {
    const value = Object.hasOwn(values, field.key) ? values[field.key] : ""
    if (!value.trim()) {
      if (field.optional) continue
      return { error: `Complete the ${field.label} field.` }
    }
    if (/[\0\r\n]/.test(value) || new TextEncoder().encode(value).length > 8192)
      return { error: `Check the ${field.label} field for line breaks or an oversized value.` }
    if (field.options?.length && !field.options.some((item) => item.value === value)) {
      return { error: `Choose an available value for ${field.label}.` }
    }
    options.push([field.key, value])
  }
  return { options: Object.fromEntries(options), revision: choices.revision }
}

// Go back to the first unanswered step on a stale deep link. In particular,
// a vanished clone source must never silently become the first VM in a list.
export function creationPlan(
  provider: VMProvider | undefined,
  machines: VMMachine[],
  draft: VMDraft,
  step: string | null,
  choices?: VMCloudChoices,
  values: Record<string, string> = {},
) {
  const errors: Partial<Record<keyof VMDraft, string | undefined>> = {}
  const media =
    provider?.id === "libvirt" && provider.create === "clone"
      ? provider.installMedia?.find((image) => image.id === draft.source)
      : undefined
  const clone = provider?.create === "clone" && !media
  const cloud = provider?.create === "cloud" ? cloudSelection(provider, choices, values) : undefined
  const source =
    clone && provider
      ? cloneSources(provider, machines).find((vm) => vm.id === draft.source)
      : undefined
  if (provider && canCreateVM(provider)) {
    errors.source = clone
      ? source
        ? undefined
        : "Choose an available machine to clone."
      : cloud
        ? cloud.error
        : media
          ? undefined
          : imageError(provider.id, draft.source)
    errors.name = vmNameError(draft.name)
    if (
      !errors.name &&
      provider.id === "linode" &&
      (draft.name.length < 3 || draft.name.includes("--"))
    )
      errors.name = "Use a Linode name with at least three characters and no consecutive hyphens."
    if (provider.id === "multipass" && draft.name === "primary")
      errors.name = "Multipass reserves primary for the instance that mounts your home folder."
    if (provider.id === "proxmox") {
      errors.vmid = resourceError(draft.vmid, 100, 999999999)
      if (
        machines.some((vm) => vm.provider === provider.id && vm.id === String(Number(draft.vmid)))
      )
        errors.vmid = "This VM ID is already in use."
    }
    if (!clone && !cloud) {
      Object.assign(errors, resourceErrors(draft))
      errors.diskGiB = resourceError(draft.diskGiB, 2, 4096)
    }
  }
  const available = provider && canCreateVM(provider)
  const furthest = !available ? 0 : errors.source ? 1 : Object.values(errors).some(Boolean) ? 2 : 3
  const asked = VM_STEPS.findIndex((item) => item.key === step)
  const at = Math.min(furthest, asked < 0 ? (available ? 1 : 0) : asked)
  const body: VMCreateRequest | undefined =
    furthest === 3
      ? {
          name: draft.name,
          source: cloud ? "" : draft.source,
          ...(cloud
            ? { options: cloud.options, revision: cloud.revision }
            : clone
              ? provider?.id === "proxmox"
                ? { vmid: Number(draft.vmid) }
                : {}
              : {
                  cpus: Number(draft.cpus),
                  memoryMiB: Number(draft.memoryMiB),
                  diskGiB: Number(draft.diskGiB),
                }),
        }
      : undefined
  return { errors, at, source, media, body }
}
