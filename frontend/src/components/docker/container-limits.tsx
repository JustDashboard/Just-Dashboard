"use client"

import { useId, useRef, useState } from "react"
import { patch, ApiError } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { ContainerDetail } from "@/lib/types"
import { TextLink } from "@/components/inline-link"
import { Field, FormNote } from "@/components/form"
import { DialogSubject, Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/hooks/use-auth"
import { size } from "@/components/docker/container-usage-model"
import { limitErrors, limitFields, limitsChange } from "./container-limits-model"

/**
 * The container's memory limit and processor quota, changed in place: the one
 * thing about a container Docker lets change without replacing it, applied to
 * the running cgroup at once (`PATCH /docker/containers/{id}/resources`). Each
 * field opens holding the limit as it stands; a field emptied lifts its limit
 * (`-1`, which the backend turns into a figure past the machine since Docker's
 * update has no "none"), and a field left as it opened is not sent.
 *
 * It was a form that opened inside the Limits block and grew it by two fields,
 * two buttons and a paragraph; a small dialog keeps the readings where they
 * stood.
 */
export function LimitsDialog({
  detail,
  hostCpus,
  open,
  onClose,
  onSaved,
}: {
  detail: Pick<ContainerDetail, "id" | "name" | "memoryLimit" | "cpuLimit" | "composeStack">
  /** The server's cores, when a reading has said them: Docker takes no more. */
  hostCpus?: number
  open: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const form = useId()
  const { can } = useAuth()
  const memoryLimit = detail.memoryLimit ?? 0
  const cpuLimit = detail.cpuLimit ?? 0
  const current = limitFields(memoryLimit, cpuLimit)
  const [memory, setMemory] = useState(current.memory)
  const [cpus, setCpus] = useState(current.cpus)
  const [busy, setBusy] = useState(false)
  // Each opening starts from the limits as they stand now, not as they
  // stood when the dialog was last closed.
  const [shown, setShown] = useState(open)
  if (open !== shown) {
    setShown(open)
    if (open) {
      setMemory(current.memory)
      setCpus(current.cpus)
    }
  }
  // The first field, so a number can be typed the moment it opens.
  const first = useRef<HTMLInputElement>(null)
  const change = limitsChange({ memory, cpus }, current, hostCpus)
  const errors = limitErrors({ memory, cpus }, current, hostCpus)
  // As the Usage tab says them: three figures, a quota to the hundredth.
  const cores = Number(cpuLimit.toFixed(2))

  const close = () => {
    if (busy) return
    onClose()
  }
  const save = async () => {
    if (!change || busy) return
    setBusy(true)
    try {
      const res = await patch<{ warnings: string[] }>(
        `/docker/containers/${detail.id}/resources`,
        change,
        {},
      )
      if (res.warnings?.length) {
        notify.warning("Applied, with a caveat", { description: res.warnings[0] })
      } else {
        notify.success("Limits updated")
      }
      onClose()
      onSaved()
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      notify.error("Could not change the limits", message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && close()}
      title="Limits"
      description={`Memory and processor limits for ${detail.name}`}
      size="sm"
      initialFocus={first}
      footer={
        <>
          <Button variant="outline" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!change} pending={busy}>
            Apply
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <DialogSubject
          mono
          name={<span className="wrap-anywhere whitespace-normal">{detail.name}</span>}
        />
        {/* Text fields, not number ones: a number field hands back nothing
            for what it cannot parse, which read as an emptied field and
            offered to lift the limit. */}
        <Field
          label="Memory in MiB"
          htmlFor="limit-memory"
          hint={limitHint(memoryLimit > 0 ? size(memoryLimit) : "", memory)}
          error={errors.memory}
        >
          <Input
            ref={first}
            disabled={busy}
            id="limit-memory"
            inputMode="numeric"
            autoComplete="off"
            value={memory}
            placeholder="No limit"
            onChange={(event) => setMemory(event.target.value)}
            className="font-id"
          />
        </Field>
        <Field
          label="Processor in cores"
          htmlFor="limit-cpus"
          hint={limitHint(cpuLimit > 0 ? `${cores} ${cores === 1 ? "core" : "cores"}` : "", cpus)}
          error={errors.cpus}
        >
          <Input
            id="limit-cpus"
            disabled={busy}
            inputMode="decimal"
            autoComplete="off"
            value={cpus}
            placeholder="No limit"
            onChange={(event) => setCpus(event.target.value)}
            className="font-id"
          />
        </Field>
        {detail.composeStack && (
          <FormNote>
            The next deploy of {detail.composeStack} resets it.{" "}
            {/* The compose file is an administrator's to edit, as the
                stack's Compose tab is. */}
            {can("system.admin") && (
              <TextLink
                className="font-medium text-foreground"
                href={`/docker/stacks/${encodeURIComponent(detail.composeStack)}?tab=compose&remedy=nomemorylimit`}
              >
                Set it in compose
              </TextLink>
            )}
          </FormNote>
        )}
      </form>
    </Modal>
  )
}

/**
 * A field's line: the limit as it stands, or, once the field is emptied on a
 * container that has one, that Apply lifts it.
 */
function limitHint(now: string, value: string) {
  if (!now) return "Now no limit"
  return value.trim() === "" ? `Lifts the limit of ${now}` : `Now ${now}`
}
