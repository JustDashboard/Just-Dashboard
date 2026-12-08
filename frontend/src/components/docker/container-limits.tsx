"use client"

import { useRef, useState } from "react"
import Link from "next/link"
import { patch, ApiError } from "@/lib/api"
import { bytes } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { ContainerDetail } from "@/lib/types"
import { Field, FormNote } from "@/components/form"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

/**
 * The container's memory limit and processor quota, changed in place: the one
 * thing about a container Docker lets change without replacing it, applied to
 * the running cgroup at once (`PATCH /docker/containers/{id}/resources`). A
 * field left empty is left as it is.
 *
 * It was a form that opened inside the Limits block and grew it by two fields,
 * two buttons and a paragraph; a small dialog keeps the readings where they
 * stood.
 */
export function LimitsDialog({
  detail,
  open,
  onClose,
  onSaved,
}: {
  detail: Pick<ContainerDetail, "id" | "name" | "memoryLimit" | "cpuLimit" | "composeStack">
  open: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const [memory, setMemory] = useState("")
  const [cpus, setCpus] = useState("")
  const [busy, setBusy] = useState(false)
  // The first field, so a number can be typed the moment it opens.
  const first = useRef<HTMLInputElement>(null)
  const memoryLimit = detail.memoryLimit ?? 0
  const cpuLimit = detail.cpuLimit ?? 0
  const memoryMb = Number(memory) || undefined
  const cores = Number(cpus) || undefined

  const close = () => {
    if (busy) return
    setMemory("")
    setCpus("")
    onClose()
  }
  const save = async () => {
    setBusy(true)
    try {
      const res = await patch<{ warnings: string[] }>(
        `/docker/containers/${detail.id}/resources`,
        { memoryMb, cpus: cores },
        {},
      )
      if (res.warnings?.length) {
        notify.warning("Applied, with a caveat", { description: res.warnings[0] })
      } else {
        notify.success("Limits updated")
      }
      setMemory("")
      setCpus("")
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
          <Button
            onClick={() => void save()}
            disabled={memoryMb === undefined && cores === undefined}
            pending={busy}
          >
            Apply
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (memoryMb !== undefined || cores !== undefined) void save()
        }}
      >
        <Field
          label="Memory in MiB"
          htmlFor="limit-memory"
          hint={memoryLimit > 0 ? `Now ${bytes(memoryLimit)}` : "Now no limit"}
        >
          <Input
            ref={first}
            id="limit-memory"
            type="number"
            min={6}
            inputMode="numeric"
            value={memory}
            placeholder={memoryLimit > 0 ? String(Math.round(memoryLimit / 2 ** 20)) : "No limit"}
            onChange={(event) => setMemory(event.target.value)}
            className="font-mono"
          />
        </Field>
        <Field
          label="Processor in cores"
          htmlFor="limit-cpus"
          hint={
            cpuLimit > 0 ? `Now ${cpuLimit} ${cpuLimit === 1 ? "core" : "cores"}` : "Now no quota"
          }
        >
          <Input
            id="limit-cpus"
            type="number"
            min={0.01}
            step="0.5"
            inputMode="decimal"
            value={cpus}
            placeholder={cpuLimit > 0 ? String(cpuLimit) : "No quota"}
            onChange={(event) => setCpus(event.target.value)}
            className="font-mono"
          />
        </Field>
        {detail.composeStack && (
          <FormNote>
            The next deploy of {detail.composeStack} resets it.{" "}
            <Link
              className="font-medium text-foreground underline underline-offset-2"
              href={`/docker/stacks/${encodeURIComponent(detail.composeStack)}?tab=compose&remedy=nomemorylimit`}
            >
              Set it in compose
            </Link>
          </FormNote>
        )}
      </form>
    </Modal>
  )
}
