"use client"

import { useId, useState } from "react"
import { errorMessage, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { DiagnosticRun } from "@/lib/network/diagnostics"
import { BLOCK_DURATIONS, type AddressBlock } from "@/lib/network/traffic"
import { usePoll } from "@/hooks/use-poll"
import { Modal } from "@/components/modal"
import { Field, FormNote } from "@/components/form"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Segments } from "@/components/segments"
import { Select, SelectItem } from "@/components/ui/select"

/** The incident choice: none, a new saved run, or an existing one by id. */
const NONE = "none"
const NEW = "new"

/**
 * Block a remote address from the connection it made, with a reason and an
 * end. The block is a source deny added through the firewall's guarded path —
 * the server refuses the address this browser arrives from — and the record
 * beside it keeps why, until when and which incident it belongs to; an ended
 * block is lifted by the server whether or not this page is open.
 *
 * The incident is a saved diagnostic run: an existing one, or a new one that
 * starts by recording who owns the address, so the block has evidence to
 * point at rather than a sentence.
 */
export function BlockDialog({
  address,
  context,
  onClose,
  onBlocked,
}: {
  address: string
  /** What the reader was looking at, offered as the reason. */
  context: string
  onClose: () => void
  onBlocked: (block: AddressBlock) => void
}) {
  const form = useId()
  const [reason, setReason] = useState(context)
  const [duration, setDuration] = useState(String(86400))
  const [incident, setIncident] = useState(NEW)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const runs = usePoll<DiagnosticRun[]>(
    (signal) => get("/network/diagnostics/", undefined, signal),
    0,
  )
  const problem =
    reason.trim().length === 0
      ? "Say why; the reason is what the record shows later."
      : reason.length > 200
        ? "Keep the reason under 200 characters."
        : undefined
  const submit = async () => {
    if (problem || busy) return
    setBusy(true)
    setError(undefined)
    try {
      let incidentRunId: string | undefined
      if (incident === NEW) {
        const run = await post<DiagnosticRun>("/network/diagnostics/", {
          name: `Blocked ${address}: ${reason.trim()}`.slice(0, 100),
          request: { tool: "asn", target: address },
        })
        incidentRunId = run.id
      } else if (incident !== NONE) {
        incidentRunId = incident
      }
      const block = await post<AddressBlock>("/firewall/blocks", {
        address,
        reason: reason.trim(),
        durationSeconds: Number(duration),
        ...(incidentRunId ? { incidentRunId } : {}),
      })
      notify.success(`${address} blocked`, {
        description:
          Number(duration) === 0
            ? "The deny sits in front of every allow until it is lifted."
            : "The deny sits in front of every allow and is lifted when it ends.",
      })
      onBlocked(block)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={`Block ${address}`}
      description={`Deny ${address} at the firewall with a reason and an end`}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="h-auto min-h-(--control-h) max-w-full wrap-anywhere whitespace-normal"
            type="submit"
            form={form}
            disabled={Boolean(problem) || busy}
            pending={busy}
          >
            Block {address}
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <FormNote>Refused for the address this browser arrives from.</FormNote>
        <Field label="Reason" htmlFor="block-reason" error={reason ? problem : undefined}>
          <Input
            id="block-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={200}
          />
        </Field>
        <Field label="For">
          <Segments
            label="How long the block lasts"
            value={duration}
            onChange={setDuration}
            scrollable
            options={BLOCK_DURATIONS.map(({ value, label }) => ({ value: String(value), label }))}
          />
        </Field>
        <Field
          label="Incident"
          htmlFor="block-incident"
          hint="A saved diagnostic run the block belongs to; a new one records who owns the address."
        >
          <Select
            value={incident}
            onValueChange={setIncident}
            id="block-incident"
            className="w-full"
          >
            <SelectItem value={NEW}>Open an incident: save who owns {address}</SelectItem>
            <SelectItem value={NONE}>No incident</SelectItem>
            {(runs.data ?? []).map((run) => (
              <SelectItem key={run.id} value={run.id}>
                {run.name}
              </SelectItem>
            ))}
          </Select>
        </Field>
        {error && (
          <p role="alert" className="text-body text-destructive">
            {error}
          </p>
        )}
      </form>
    </Modal>
  )
}
