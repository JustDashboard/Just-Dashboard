"use client"

import { Layers } from "@/components/icons"
import { ProductLogo, platformProduct } from "@/components/product-logo"
import { Status, toneFor } from "@/components/status-dot"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import type { VMAction, VMInventory, VMMachine, VMProvider } from "@/lib/types"
import { machinePath, matchesVMTarget, validMachineRoute, VM_STATES } from "@/lib/vms"

export async function readVMTarget(vm: VMMachine, action: VMAction, signal?: AbortSignal) {
  if (!validMachineRoute(vm.provider, vm.id))
    throw new Error("This machine does not have a valid provider ID.")
  const target = await get<VMMachine>(machinePath(vm.provider, vm.id), undefined, signal)
  if (!matchesVMTarget(vm, target, action)) {
    throw new Error("The machine or its available actions changed. Refresh and select it again.")
  }
  return target
}

export function useVMInventory(
  enabled = true,
  { provider, creating = false }: { provider?: string; creating?: boolean } = {},
) {
  return usePoll(
    async (signal) => {
      const data = await get<VMInventory>("/vms", provider ? { provider } : undefined, signal)
      if (!Array.isArray(data?.providers) || !Array.isArray(data?.machines)) {
        throw new Error("The server did not return a virtual machine inventory.")
      }
      return data
    },
    15000,
    [provider],
    // The creation form owns the pending submission and the resulting job link.
    { enabled, key: provider ? undefined : "/vms", retainOnChange: creating },
  )
}

export { useJobs as useVMJobs } from "@/hooks/use-jobs"

export function providerLogo(provider: string) {
  if (provider === "libvirt") return "qemu"
  if (provider === "multipass") return "ubuntu"
  if (provider === "gce") return "google-cloud"
  if (provider === "oci") return "oracle"
  // Standalone observations can come from different hypervisors.
  if (
    [
      "proxmox",
      "virtualbox",
      "incus",
      "lxd",
      "xen",
      "vmware",
      "aws",
      "azure",
      "digitalocean",
      "hetzner",
      "linode",
      "vultr",
      "scaleway",
      "upcloud",
    ].includes(provider)
  ) {
    return provider
  }
}

export function machineLogo(vm: VMMachine) {
  const platform = vm.os?.toLowerCase().split(/[ /-]/)[0]
  return platformProduct(platform) ?? providerLogo(vm.provider)
}

export function VMMark({ machine }: { machine: VMMachine }) {
  return <ProductLogo size="sm" id={machineLogo(machine)} fallback={Layers} />
}

export function VMState({ machine, announce }: { machine: VMMachine; announce?: boolean }) {
  if (machine.provider === "standalone") return <Status label="Detected" tone="stopped" />
  return (
    <Status
      tone={machine.state === "suspended" ? "warning" : toneFor(machine.state)}
      label={VM_STATES[machine.state] ?? "Unknown"}
      announce={announce && "Machine state"}
    />
  )
}

export function ProviderState({ provider }: { provider: VMProvider }) {
  const ready = provider.status === "ready"
  const missing = provider.status === "missing"
  const disconnected = provider.status === "disconnected"
  return (
    <Status
      tone={ready ? "running" : missing || disconnected ? "stopped" : "warning"}
      label={
        ready ? "Ready" : missing ? "Not found" : disconnected ? "Not connected" : "Unavailable"
      }
    />
  )
}
