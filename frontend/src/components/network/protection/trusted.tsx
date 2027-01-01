"use client"

import { useState } from "react"
import { useAuth } from "@/hooks/use-auth"
import { del, put } from "@/lib/api"
import { editCurrent, type CurrentRow } from "@/lib/current-row"
import { relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { ProtectionTrusted, ProtectionView } from "@/lib/types"
import { Check, Pencil, Trash, Warning } from "@/components/icons"
import { useConfirm } from "@/components/confirm-dialog"
import { useDiscardGuard, useMoved } from "@/components/discard-guard"
import { Field, FieldRow } from "@/components/form"
import { DimActions } from "@/components/icon-action"
import { Modal } from "@/components/modal"
import { Panel } from "@/components/panel"
import { Row, RowList } from "@/components/row-list"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { VerbMenu, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { Cidr } from "@/components/address"
import { ADDRESS_ROW } from "@/components/network/protection/exceptions"
import {
  EXPIRY_CHOICES,
  KEEP_EXPIRY,
  ORIGIN_WORD,
  trustedExpiry,
  trustedExpiryChoice,
  trustedNoteWord,
  trustedState,
} from "@/components/network/protection/reading"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * The addresses no blocklist and no limit may ever refuse: this machine, the
 * dashboard's own allowlist, the address this browser is reading from, and
 * any the reader has kept. Every drop the gateway makes is preceded by this
 * set, which is why a country list cannot lock the operator out. Each says
 * where it came from, and a removable one can be taken out — the server
 * refuses to forget the reader's own address while nothing else would still
 * cover it.
 *
 * A kept address carries who kept it, why, until when, and when an operator
 * last signed in from it. One nobody has used or confirmed in a month is
 * marked stale, so addresses that accumulate as operators move between
 * networks are reviewed rather than trusted forever: confirm one that is
 * still needed, or stop trusting it.
 *
 * When this browser's address is not in the set a notice says so, because it
 * is then the one address a list or a limit may refuse.
 */
export function TrustedList({
  view,
  current,
  onChanged,
}: {
  view: Pick<ProtectionView, "trusted" | "client" | "clientTrusted">
  /** The entry as the server has it now: confirming one saves its note and its end again. */
  current: CurrentRow<ProtectionTrusted>
  onChanged: () => void
}) {
  const { can } = useAuth()
  const { confirm, dialog } = useConfirm({ refresh: onChanged })
  const [editing, setEditing] = useState<ProtectionTrusted>()
  const [confirming, setConfirming] = useState<string>()
  const remove = (address: string, you: boolean) =>
    confirm({
      title: `Stop trusting ${address}`,
      confirmLabel: "Stop trusting",
      description: (
        <p>
          {you
            ? "This is the address you are reading this page from. Blocklists and limits may refuse it from now on."
            : "Blocklists and limits may refuse it from now on."}
        </p>
      ),
      action: async () => {
        await del("/network/protection/trusted", { query: { address } })
        notify.success(`${address} is no longer trusted`)
        onChanged()
        return "reported"
      },
    })
  const confirmStill = async (entry: ProtectionTrusted) => {
    // One review per press: a second press while the first is out sent a second.
    if (confirming) return
    setConfirming(entry.address)
    try {
      const now = await current(entry)
      await put("/network/protection/trusted", {
        address: now.address,
        reason: now.reason ?? "",
        expiresAt: now.expiresAt && !now.expired ? now.expiresAt : "",
        confirm: true,
      })
      notify.success(`${entry.address} is confirmed as still needed`)
      onChanged()
    } catch (err) {
      notify.error(`${entry.address} was not confirmed`, err)
    } finally {
      setConfirming(undefined)
    }
  }
  const verbs = (entry: ProtectionTrusted): Verb[] => [
    {
      key: "confirm",
      label: "Confirm still needed",
      icon: Check,
      disabled: confirming !== undefined,
      run: () => void confirmStill(entry),
    },
    {
      key: "edit",
      label: "Edit why and until when",
      icon: Pencil,
      run: () => void editCurrent(current, entry, setEditing),
    },
    ...(can("destructive")
      ? [
          {
            key: "remove",
            label: "Stop trusting",
            icon: Trash,
            danger: true,
            run: () => remove(entry.address, entry.origin === "you"),
          },
        ]
      : []),
  ]
  const stale = view.trusted.filter((t) => t.stale).length
  const admin = can("system.admin")
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {!view.clientTrusted && (
        <Notice tone="warning" icon={Warning} title="Your own address is not trusted">
          <span className="font-id text-foreground">{view.client}</span> is in no entry below, so a
          blocklist or a limit that matches it would cut you off.
        </Notice>
      )}
      {stale > 0 && (
        <Notice
          tone="warning"
          icon={Warning}
          title={`${stale} kept ${stale === 1 ? "address is" : "addresses are"} stale`}
        >
          Nobody has signed in from {stale === 1 ? "it" : "them"} or confirmed{" "}
          {stale === 1 ? "it" : "them"} in thirty days.
        </Notice>
      )}
      <Panel framed>
        <RowList className="@container/rows">
          {view.trusted.map((entry) => {
            const note = entry.removable ? trustedNoteWord(entry, relativeTime) : undefined
            const state = trustedState(entry)
            return (
              <Row
                key={entry.address}
                className={ADDRESS_ROW}
                // A block, so the title's line is the mono face's own 20px: as a
                // span in the body face's line it made the row a pixel taller
                // than the waiting row (`ROW_HEIGHT`).
                title={
                  <Cidr
                    className="block truncate @max-3xs/rows:wrap-anywhere @max-3xs/rows:whitespace-normal"
                    cidr={entry.address}
                  />
                }
                subtitle={
                  state || note ? (
                    <>
                      {state && (
                        <span className="sm:hidden">
                          <Status tone={state.tone} label={state.label} className="align-top" />
                          {note && " · "}
                        </span>
                      )}
                      {note}
                    </>
                  ) : undefined
                }
                trailing={
                  <>
                    {state && (
                      <Status tone={state.tone} label={state.label} className="max-sm:hidden" />
                    )}
                    <span className="text-right text-hint text-muted-foreground sm:w-24">
                      {ORIGIN_WORD[entry.origin]}
                    </span>
                    {admin &&
                      (entry.removable ? (
                        <DimActions>
                          <VerbMenu verbs={verbs(entry)} label={`${entry.address} actions`} />
                        </DimActions>
                      ) : (
                        // The width of the menu it does not have, so the origin
                        // words of a column of rows line up.
                        <span aria-hidden className="size-7 shrink-0" />
                      ))}
                  </>
                }
              />
            )
          })}
        </RowList>
      </Panel>
      {editing && (
        <TrustedNoteModal
          entry={editing}
          onOpenChange={(open) => !open && setEditing(undefined)}
          onSaved={onChanged}
        />
      )}
      {dialog}
    </div>
  )
}

/** Why an address is kept, and until when. An expiry asks for the destructive capability. */
function TrustedNoteModal({
  entry,
  onOpenChange,
  onSaved,
}: {
  entry: ProtectionTrusted
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const { can } = useAuth()
  const [reason, setReason] = useState(entry.reason ?? "")
  // An address that already ends opens on its own end, so a note saved
  // without touching it leaves the end where it was.
  const [expiry, setExpiry] = useState(() => trustedExpiryChoice(entry))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { asking, dismiss, footer } = useDiscardGuard({
    dirty: useMoved(reason, expiry),
    busy,
    onClose: () => onOpenChange(false),
  })
  const submit = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await put("/network/protection/trusted", {
        address: entry.address,
        reason: reason.trim(),
        expiresAt: trustedExpiry(entry, expiry),
        confirm: true,
      })
      notify.success(`${entry.address} is saved`)
      onOpenChange(false)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const expires = expiry !== "never"
  return (
    <Modal
      open
      onOpenChange={dismiss}
      title={<MonoValue value={entry.address} className="min-w-0" />}
      description="Why this address is trusted, and until when"
      footer={
        footer ?? (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="trusted-form"
              disabled={busy || (expires && !can("destructive"))}
              pending={busy}
            >
              Save
            </Button>
          </>
        )
      }
    >
      <form
        id="trusted-form"
        className="flex min-w-0 flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && !asking && (!expires || can("destructive"))) void submit()
        }}
      >
        <FieldRow>
          <Field label="Why" htmlFor="trusted-reason" hint="Who uses it: home, office, CI">
            <Input
              id="trusted-reason"
              value={reason}
              placeholder="Office network"
              onChange={(event) => setReason(event.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field
            label="Trust ends"
            htmlFor="trusted-expiry"
            hint="After it, a list or a limit may refuse it"
          >
            <Select value={expiry} onValueChange={setExpiry} id="trusted-expiry" className="w-full">
              {entry.expiresAt && !entry.expired && (
                <SelectItem value={KEEP_EXPIRY}>
                  As it is: {relativeTime(entry.expiresAt)}
                </SelectItem>
              )}
              {EXPIRY_CHOICES.map((c) => (
                <SelectItem key={c.value || "never"} value={c.value || "never"}>
                  {c.label}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </FieldRow>
        <p className="text-hint text-muted-foreground">
          Saving also records that you reviewed it today.
        </p>
        {error && (
          <p role="alert" className="animate-rise text-body text-destructive">
            {error}
          </p>
        )}
      </form>
    </Modal>
  )
}
