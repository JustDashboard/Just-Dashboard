"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useConfirm } from "@/components/confirm-dialog"
import { FormFact } from "@/components/form"
import { Copy, Pause, Play, RotateClockwise, StopCircle, Terminal, Trash } from "@/components/icons"
import { usePrompt } from "@/components/prompt-dialog"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import type { Verb } from "@/components/verbs"
import { useAuth } from "@/hooks/use-auth"
import { sharedPoll } from "@/hooks/poll-share"
import { errorMessage, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { VMAction, VMChange, VMMachine, VMSnapshot } from "@/lib/types"
import {
  createHref,
  displayID,
  machineHref,
  machinePath,
  mayChangeVM,
  nativeVMConsole,
  providerName,
  snapshotTime,
} from "@/lib/vms"
import { snapshotNameError } from "@/lib/vms-create"
import { readVMTarget, VMMark } from "./shared"

const POWER = [
  { action: "start", label: "Start", icon: Play },
  { action: "resume", label: "Resume", icon: Play },
  { action: "restart", label: "Restart", icon: RotateClockwise },
  { action: "pause", label: "Pause", icon: Pause },
  { action: "shutdown", label: "Shut down", icon: StopCircle },
  { action: "force-stop", label: "Force stop", icon: StopCircle },
  { action: "undefine", label: "Undefine", icon: Trash },
  { action: "delete", label: "Delete", icon: Trash },
] as const

const WARNINGS = {
  shutdown: "Ask the guest to shut down. Its services will be unavailable until it starts again.",
  "force-stop": "Cut power immediately. The disks remain, but unwritten data may be lost.",
  undefine: "Remove the machine definition from Libvirt. The disks remain on the server.",
  delete:
    "Permanently remove this machine and its provider-managed storage, including its snapshots.",
}

function warningFor(vm: VMMachine, action: VMAction) {
  if (vm.provider === "xen" && (action === "shutdown" || action === "force-stop"))
    return (
      "Xen only lists active guests. Stopping this one removes it from the list. You need the original host configuration to start it again." +
      (action === "force-stop" ? " Unwritten data may be lost." : "")
    )
  if (vm.cloud) {
    if (action === "start" || action === "resume")
      return `${providerName(vm.provider)} may charge your account for compute, storage and network use while this machine runs.`
    if (action === "force-stop")
      return "Stop this cloud machine immediately. Unwritten data and temporary storage may be lost. Provider charges may continue."
    if (action === "restart")
      return "Restart this cloud machine. Its services will be interrupted and charges may continue."
    if (action === "pause")
      return "Suspend this cloud machine. Its services will be interrupted and the provider may charge for saved state."
    if (action === "delete" && vm.provider === "upcloud")
      return "Permanently delete this server. Disks, backups and IPv4 addresses set to keep remain on your account and may incur charges."
    if (action === "delete" && vm.provider === "scaleway")
      return "Permanently delete this server and its local and scratch volumes. Retained storage and addresses may still incur charges."
    if (action === "delete" && vm.provider === "linode")
      return "Permanently delete this Linode, its disks and all backups, including the manual snapshot. Attached storage may continue to incur charges."
    if (action === "delete" && vm.provider === "hetzner")
      return "Permanently delete this server, its local disk and its automatic backups. Independent snapshots and volumes remain and may incur charges."
    if (action === "delete")
      return "Permanently delete this cloud machine. Attached data may be lost. Retained disks, snapshots and addresses may continue to incur charges."
    if (vm.provider === "azure" && action === "shutdown")
      return "Shut down this Azure machine. Its services will be unavailable. Azure continues billing for compute until you deallocate it."
    if (action === "shutdown")
      return "Ask the cloud provider to stop this machine. Its services will be unavailable. Storage and other charges may continue."
  }
  return Object.hasOwn(WARNINGS, action) ? WARNINGS[action as keyof typeof WARNINGS] : undefined
}

function subject(vm: VMMachine, snapshot?: VMSnapshot) {
  return {
    mark: <VMMark machine={vm} />,
    name: snapshot?.name ?? vm.name,
    facts: (
      <>
        {snapshot?.created && <FormFact label="Created">{snapshotTime(snapshot)}</FormFact>}
        {snapshot && snapshot.id !== snapshot.name && (
          <FormFact label="Snapshot ID" mono>
            {snapshot.id}
          </FormFact>
        )}
        {snapshot && (
          <FormFact label="Machine" mono>
            {vm.name}
          </FormFact>
        )}
        <FormFact label="Provider">{providerName(vm.provider)}</FormFact>
        {vm.project && (
          <FormFact label="Project" mono>
            {vm.project}
          </FormFact>
        )}
        {displayID(vm) && (
          <FormFact label={snapshot ? "Machine ID" : "ID"} mono>
            {displayID(vm)}
          </FormFact>
        )}
      </>
    ),
  }
}

// A fleet row and the machine header share the same checks and confirmations.
// Key busy state by provider too. Two providers can own the same ID.
export function useVMControls(refresh: () => void, onRemove?: () => void) {
  const { can } = useAuth()
  const router = useRouter()
  const { confirm, dialog } = useConfirm()
  const { prompt, dialog: promptDialog } = usePrompt()
  const requests = useRef(new Set<string>())
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [failure, setFailure] = useState("")
  const busy = (vm: VMMachine) => pending.has(machinePath(vm.provider, vm.id))
  const allowed = (vm: VMMachine, action: VMAction) => mayChangeVM(vm, action, can)

  const lastPowerRequest = useRef(0)
  const lifetime = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])

  const exclusive = async <T,>(vm: VMMachine, work: (path: string) => Promise<T>) => {
    const path = machinePath(vm.provider, vm.id)
    if (requests.current.has(path)) throw new Error("A change to this machine is already running.")
    requests.current.add(path)
    setPending(new Set(requests.current))
    setFailure("")
    try {
      return await work(path)
    } finally {
      requests.current.delete(path)
      setPending(new Set(requests.current))
    }
  }

  const change = (vm: VMMachine, { action, ...fields }: VMChange) =>
    exclusive(vm, async (path) => {
      // The token and the confirmation refer to the same read. Never fetch
      // a replacement token on submit, including after a conflict.
      if (!vm.targetToken) throw new Error("Refresh the machine and review the change again.")
      await post(`${path}/${action}`, { ...fields, targetToken: vm.targetToken })
      // Detail requests own a separate poll. A quick Back must not reuse the
      // fleet answer from before a successful change or deletion.
      if (onRemove) sharedPoll("/vms").invalidate("change")
      if (onRemove && (action === "delete" || action === "undefine")) onRemove()
      else refresh()
    })

  const run = async (vm: VMMachine, action: VMChange["action"], message: string) => {
    try {
      await change(vm, { action })
      notify.success(vm.cloud ? `Request accepted for ${vm.name}` : message)
    } catch (error) {
      setFailure(`${vm.name} · ${errorMessage(error)}`)
    }
  }

  const power = async (vm: VMMachine, action: (typeof POWER)[number]["action"], label: string) => {
    const request = ++lastPowerRequest.current
    let target = vm
    if (!target.targetToken) {
      // Fleet rows are summaries. Check the exact machine and its supported
      // action before asking for confirmation or making a one-click request.
      const signal = lifetime.current?.signal
      try {
        target = await exclusive(vm, () => readVMTarget(vm, action, signal))
      } catch (error) {
        if (!signal?.aborted) {
          setFailure(`${vm.name} · ${errorMessage(error)}`)
          refresh()
        }
        return
      }
      if (signal?.aborted || !allowed(target, action)) return
    }
    const warning = warningFor(target, action)
    if (!warning) return run(target, action, `${label} requested for ${target.name}`)
    // A slow read for a different row cannot replace a newer confirmation.
    if (request !== lastPowerRequest.current) return
    confirm({
      title: `${label} virtual machine`,
      subject: subject(target),
      description: warning,
      confirmLabel: label,
      action: async () => {
        await change(target, { action })
        if (target.cloud) {
          notify.success(`${label} request accepted for ${target.name}`)
          return "reported" as const
        }
      },
    })
  }

  const verbs = (vm: VMMachine, openConsole?: () => void, fromProvider = false) => {
    const controls: Verb[] = []
    const disabled = busy(vm)
    if (
      can("terminal") &&
      (!vm.cloud || can("system.admin")) &&
      !vm.consoleDisabled &&
      (!openConsole || !!vm.targetToken) &&
      vm.state === "running" &&
      (nativeVMConsole(vm, can) || vm.display === "vnc" || vm.ssh?.length || vm.keySSH?.length)
    ) {
      const href = machineHref(vm, fromProvider) + (fromProvider ? "&tab=console" : "?tab=console")
      controls.push({
        key: "console",
        label: "Open console",
        short: "Console",
        inline: true,
        icon: Terminal,
        href: openConsole ? undefined : href,
        internal: true,
        run: openConsole ?? (() => router.push(href)),
      })
    }
    for (const item of POWER) {
      const { action, icon } = item
      if (!allowed(vm, action)) continue
      const label = action === "pause" && vm.provider === "multipass" ? "Suspend" : item.label
      controls.push({
        key: action,
        label,
        icon,
        disabled,
        danger: Object.hasOwn(WARNINGS, action),
        inline: action === "start" || action === "resume",
        run: () => void power(vm, action, label),
      })
    }
    if (allowed(vm, "clone")) {
      const href = createHref(vm.provider, vm.id)
      const index = controls.findIndex((verb) => verb.danger)
      controls.splice(index < 0 ? controls.length : index, 0, {
        key: "clone",
        label: "Clone",
        icon: Copy,
        href,
        internal: true,
        run: () => router.push(href),
        disabled,
        inline: vm.state === "template",
      })
    }
    return controls
  }

  const snapshot = (vm: VMMachine) =>
    prompt({
      title: "Create snapshot",
      label: "Snapshot name",
      verb: "Create",
      mono: true,
      facts: [
        { label: "Machine", value: vm.name, mono: true },
        { label: "Provider", value: providerName(vm.provider) },
      ],
      hint:
        vm.provider === "linode"
          ? "Linode stores manual snapshots unencrypted and may charge for backups. Keep a separate backup."
          : vm.cloud
            ? "Your cloud provider may charge for snapshot storage. Keep a separate backup."
            : "Only storage supported by the provider is included. Keep a separate backup.",
      validate: (name) => (name ? snapshotNameError(vm, name) : undefined),
      onSubmit: async (name) => {
        await change(vm, { action: "snapshot", snapshot: name })
        notify.success(
          vm.cloud ? `Snapshot request accepted for ${name}` : `Created snapshot ${name}`,
        )
      },
    })

  const applySnapshot = (
    vm: VMMachine,
    item: VMSnapshot,
    action: "restore" | "delete-snapshot",
  ) => {
    const restore = action === "restore"
    confirm({
      title: restore ? "Restore snapshot" : "Delete snapshot",
      subject: subject(vm, item),
      description:
        restore && vm.cloud
          ? vm.provider === "linode"
            ? "Replace all disks and configuration profiles with this backup. Changes since the backup will be lost. Cloud charges may apply."
            : vm.provider === "hetzner"
              ? "Rebuild the server using this snapshot. Its current disk will be lost. Hetzner can run the original cloud-init data again and login credentials may change. Cloud charges may apply."
              : vm.provider === "upcloud"
                ? "Replace the contents of the attached disk with this backup. Changes since the backup will be lost. Cloud charges may apply."
                : "Rebuild the machine using this snapshot. Changes on its current disk will be lost. Cloud charges may apply."
          : restore
            ? "Replace the machine’s current state. Changes since this snapshot will be lost. The provider may remove newer snapshots or return the machine to its earlier power state."
            : "Permanently remove this recovery point. The virtual machine remains.",
      confirmLabel: restore ? "Restore" : "Delete",
      action: async () => {
        await change(vm, { action, snapshot: item.id })
        if (vm.cloud) {
          notify.success(`Snapshot request accepted for ${item.name}`)
          return "reported" as const
        }
      },
    })
  }

  return {
    busy,
    allowed,
    change,
    run,
    verbs,
    snapshot,
    applySnapshot,
    dialogs: (
      <>
        {dialog}
        {promptDialog}
      </>
    ),
    error: failure && (
      <Notice
        tone="danger"
        live="alert"
        title="Could not change the virtual machine"
        action={
          <Button size="sm" variant="outline" onClick={() => setFailure("")}>
            Dismiss
          </Button>
        }
      >
        {failure}
      </Notice>
    ),
  }
}

export type VMControls = ReturnType<typeof useVMControls>
