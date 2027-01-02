"use client"

import { useState } from "react"
import { del, post } from "@/lib/api"
import { compactCount, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { ProtectionBlocklist, ProtectionException } from "@/lib/types"
import { LockOpen, Plus, Trash } from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { useDiscardGuard, useMoved } from "@/components/discard-guard"
import { Field, FieldRow } from "@/components/form"
import { DimActions, IconAction } from "@/components/icon-action"
import { Modal } from "@/components/modal"
import { Row, RowList } from "@/components/row-list"
import { EmptyState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { NETWORK_ROW } from "@/components/network/reading-layout"
import { Cidr } from "@/components/address"
import { EXPIRY_CHOICES, exceptionState, expiryFrom } from "@/components/network/protection/reading"
import { useAuth } from "@/hooks/use-auth"

/**
 * Networks let past the drops on purpose: for one list, or for every list and
 * limit, each with the reason it was made and, if it was given one, the time
 * it ends. The end is written into the rule itself, so the kernel stops
 * honouring it then whether or not the dashboard is running; the dashboard
 * only tidies it away afterwards. What each has let through is counted.
 *
 * A row is one line at one height: the address over why and for what, then
 * what it let through and how it stands — ending, ended, or held until it is
 * removed — as a state word in a column of its own.
 *
 * Making one gives part of a list away and removing one can refuse someone
 * who relies on it, so both ask for the destructive capability.
 */
export function ExceptionList({
  exceptions,
  onChanged,
  onNew,
}: {
  exceptions: ProtectionException[]
  onChanged: () => void
  /** Opens the form that makes one, for an account that may. */
  onNew?: () => void
}) {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm({ refresh: onChanged })
  const removable = can("system.admin") && can("destructive")
  const remove = (e: ProtectionException) =>
    confirm({
      title: `Remove the exception for ${e.address}`,
      confirmLabel: "Remove",
      description: (
        <p>
          New connections from {e.address} are judged by {e.scopeName} again. Connections already
          open continue.
        </p>
      ),
      action: async () => {
        await del(`/network/protection/exceptions/${e.id}`)
        notify.success(`The exception for ${e.address} is removed`)
        onChanged()
        return "reported"
      },
    })
  if (exceptions.length === 0) {
    return (
      <EmptyState
        className="py-8"
        icon={LockOpen}
        title="No network is excepted from the drops"
        action={
          onNew && (
            <Button size="sm" variant="outline" onClick={onNew}>
              <Plus aria-hidden />
              New exception
            </Button>
          )
        }
      />
    )
  }
  return (
    <>
      <RowList className="@container/rows">
        {exceptions.map((e) => {
          const state = exceptionState(e, relativeTime)
          return (
            <Row
              key={e.id}
              className={ADDRESS_ROW}
              // A block, so the title's line is the mono face's own 20px: as a
              // span in the body face's line it made the row a pixel taller
              // than the waiting row (`ROW_HEIGHT`).
              title={
                <Cidr
                  className="block truncate @max-3xs/rows:wrap-anywhere @max-3xs/rows:whitespace-normal"
                  cidr={e.address}
                />
              }
              subtitle={
                <>
                  {/* The state and the figure have columns from `sm`; on a
                      phone they lead the line, which is cut at its end. */}
                  <span className="numeric sm:hidden">
                    <Status tone={state.tone} label={state.label} className="align-top" /> ·{" "}
                    {compactCount(e.packets)} let through ·{" "}
                  </span>
                  {[
                    e.reason,
                    e.scope === "all" ? "every list and limit" : e.scopeName,
                    e.createdBy ? `made by ${e.createdBy}` : undefined,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </>
              }
              trailing={
                <>
                  <span className="numeric w-28 text-right font-id text-micro text-muted-foreground max-sm:hidden">
                    {compactCount(e.packets)} let through
                  </span>
                  <span className="hidden w-44 sm:flex">
                    <Status tone={state.tone} label={state.label} />
                  </span>
                  {removable && (
                    <DimActions>
                      <IconAction
                        label={`Remove the exception for ${e.address}`}
                        onClick={() => remove(e)}
                      >
                        <Trash aria-hidden />
                      </IconAction>
                    </DimActions>
                  )}
                </>
              }
            />
          )
        })}
      </RowList>
      {dialog}
    </>
  )
}

/**
 * A row of an address list at one height, whether or not it has a second
 * line: its title and a line under it, and the row's own padding. A
 * phone's hint line is 2px taller.
 */
export const ROW_HEIGHT = "min-h-[3.75rem] phone-screen:min-h-[3.875rem]"

// Below 16rem the status and menu would leave no room for the address.
export const ADDRESS_ROW = `${ROW_HEIGHT} ${NETWORK_ROW}`

const ALL = "all"

/** The editor for a new exception: which network, where it applies, why, and until when. */
export function ExceptionModal({
  lists,
  scope: initialScope = ALL,
  onOpenChange,
  onSaved,
}: {
  lists: ProtectionBlocklist[]
  scope?: string
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const { can } = useAuth()
  const [address, setAddress] = useState("")
  const [scope, setScope] = useState(initialScope)
  const [reason, setReason] = useState("")
  const [expiry, setExpiry] = useState<string>("24h")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { asking, dismiss, footer } = useDiscardGuard({
    dirty: useMoved(address, scope, reason, expiry),
    busy,
    onClose: () => onOpenChange(false),
  })
  const ready = address.trim() && reason.trim()
  const submit = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await post("/network/protection/exceptions", {
        address: address.trim(),
        scope,
        reason: reason.trim(),
        expiresAt: expiryFrom(expiry),
      })
      notify.success(`${address.trim()} is excepted`)
      onOpenChange(false)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onOpenChange={dismiss}
      title="New exception"
      description="Let a network past the drops for a reason, until a time"
      footer={
        footer ?? (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="exception-form"
              disabled={!can("destructive") || !ready || busy}
              pending={busy}
            >
              Make exception
            </Button>
          </>
        )
      }
    >
      <form
        id="exception-form"
        className="flex min-w-0 flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          if (can("destructive") && ready && !busy && !asking) void submit()
        }}
      >
        <FieldRow>
          <Field
            label="Address or network"
            htmlFor="exception-address"
            hint="198.51.100.7 or a /24"
          >
            <Input
              id="exception-address"
              value={address}
              placeholder="198.51.100.7"
              onChange={(event) => setAddress(event.target.value)}
              className="font-id"
              autoComplete="off"
            />
          </Field>
          <Field label="Applies to" htmlFor="exception-scope">
            <Select value={scope} onValueChange={setScope} id="exception-scope" className="w-full">
              <SelectItem value={ALL}>Every list and limit</SelectItem>
              {lists.map((l) => (
                <SelectItem key={l.id} value={`blocklist:${l.id}`}>
                  {l.name}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </FieldRow>
        <FieldRow>
          <Field
            label="Why"
            htmlFor="exception-reason"
            hint="Kept with it: who needs it and for what"
          >
            <Input
              id="exception-reason"
              value={reason}
              placeholder="Partner's monitoring"
              onChange={(event) => setReason(event.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label="Ends" htmlFor="exception-expiry" hint="The kernel stops honouring it then">
            <Select
              value={expiry}
              onValueChange={setExpiry}
              id="exception-expiry"
              className="w-full"
            >
              {EXPIRY_CHOICES.map((c) => (
                <SelectItem key={c.value || "never"} value={c.value || "never"}>
                  {c.label}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </FieldRow>
        {ready && (
          <p className="text-hint wrap-anywhere text-muted-foreground">
            <span className="font-id text-foreground">{address.trim()}</span> ·{" "}
            {scope === ALL
              ? "Every list and limit"
              : (lists.find((list) => scope === `blocklist:${list.id}`)?.name ?? scope)}{" "}
            · {EXPIRY_CHOICES.find((choice) => (choice.value || "never") === expiry)?.label}
          </p>
        )}
        {error && (
          <p role="alert" className="animate-rise text-body text-destructive">
            {error}
          </p>
        )}
      </form>
    </Modal>
  )
}
