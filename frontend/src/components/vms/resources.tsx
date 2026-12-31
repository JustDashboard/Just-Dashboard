"use client"

import { useId, useState } from "react"
import { Field, FieldRow, FormFact, FormFacts } from "@/components/form"
import { SidePanel } from "@/components/side-panel"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { errorMessage } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { VMMachine } from "@/lib/types"
import { providerName } from "@/lib/vms"
import { resourceErrors, type ResourceFields } from "@/lib/vms-create"
import type { VMControls } from "./actions"
import { VMMark } from "./shared"

export function ResourceInputs({
  fields,
  patch,
  errors,
  disabled,
}: {
  fields: ResourceFields
  patch: (next: Partial<ResourceFields>) => void
  errors?: Partial<Record<keyof ResourceFields, string>>
  disabled?: boolean
}) {
  return (
    <FieldRow>
      <Field label="CPUs" error={errors?.cpus}>
        <Input
          inputMode="numeric"
          name="cpus"
          autoComplete="off"
          required
          disabled={disabled}
          value={fields.cpus}
          onChange={(event) => patch({ cpus: event.target.value })}
        />
      </Field>
      <Field label="Memory (MiB)" error={errors?.memoryMiB}>
        <Input
          inputMode="numeric"
          name="memoryMiB"
          autoComplete="off"
          required
          disabled={disabled}
          value={fields.memoryMiB}
          onChange={(event) => patch({ memoryMiB: event.target.value })}
        />
      </Field>
    </FieldRow>
  )
}

// Freeze the opening allocation alongside the draft. If it moves while the
// editor is open, ask for another look before overwriting someone else's edit.
export function ResizeVM({
  machine,
  controls,
  close,
}: {
  machine: VMMachine
  controls: VMControls
  close: () => void
}) {
  const id = useId()
  const [original] = useState(machine)
  const [fields, setFields] = useState<ResourceFields>(() => ({
    cpus: String(original.cpus ?? ""),
    memoryMiB: String(original.memoryMiB ?? ""),
  }))
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const errors = resourceErrors(fields)
  const changed =
    original.cpus !== Number(fields.cpus) || original.memoryMiB !== Number(fields.memoryMiB)
  const moved = original.cpus !== machine.cpus || original.memoryMiB !== machine.memoryMiB
  const available =
    controls.allowed(machine, "resize") && !moved && original.targetToken === machine.targetToken
  const disabled =
    controls.busy(machine) || !available || !changed || !!errors.cpus || !!errors.memoryMiB
  const save = async () => {
    if (disabled || saving) return
    setError("")
    setSaving(true)
    try {
      await controls.change(original, {
        action: "resize",
        cpus: Number(fields.cpus),
        memoryMiB: Number(fields.memoryMiB),
      })
      notify.success(
        machine.cloud
          ? `Resize request accepted for ${machine.name}`
          : `Updated resources for ${machine.name}`,
      )
      close()
    } catch (cause) {
      setError(errorMessage(cause))
      setSaving(false)
    }
  }
  return (
    <SidePanel
      open
      size="md"
      title="Edit resources"
      onOpenChange={(open) => {
        if (!open && !saving) close()
      }}
      initialFocus="body"
      footer={
        <>
          <Button variant="outline" disabled={saving} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={id} disabled={disabled} pending={saving}>
            Save changes
          </Button>
        </>
      }
    >
      <form
        noValidate
        id={id}
        className="flex min-w-0 flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <VMMark machine={original} />
          <div className="min-w-0">
            <p className="font-medium wrap-anywhere">{original.name}</p>
            <FormFacts>
              <FormFact label="Provider">{providerName(original.provider)}</FormFact>
              {original.project && (
                <FormFact label="Project" mono>
                  {original.project}
                </FormFact>
              )}
            </FormFacts>
          </div>
        </div>
        {machine.cloud && (
          <Notice tone="warning" title="Changing this allocation may change your cloud bill.">
            {(machine.provider === "hetzner" || machine.provider === "linode") &&
              "The provider can start this machine after resizing it, even if it is stopped now."}
          </Notice>
        )}
        <ResourceInputs
          fields={fields}
          errors={errors}
          patch={(patch) => setFields({ ...fields, ...patch })}
          disabled={!available || saving}
        />
        {!available && !saving && (
          <Notice
            tone="warning"
            live="alert"
            title={moved ? "The allocation changed" : "Resources can no longer be edited"}
          >
            Close this form and check the current machine before trying again.
          </Notice>
        )}
        {error && (
          <Notice tone="danger" live="alert" title="Could not update resources">
            {error}
          </Notice>
        )}
      </form>
    </SidePanel>
  )
}
