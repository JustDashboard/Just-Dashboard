"use client"

import { useEffect, useState } from "react"
import { useNow } from "@/hooks/use-now"
import { usePathname } from "next/navigation"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { get, post } from "@/lib/api"
import { setNetworkPendingApply } from "@/lib/network/pending"
import type { BoundaryAfterVerify, NetworkChangeStatus, NetworkConfirmationView } from "@/lib/types"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/confirm-dialog"
import { BoundaryChanges } from "@/components/security/boundary-view"
import { setReconnectGuardAvailable, useReconnectGuard } from "@/components/network/reconnect-guard"

/**
 * How often an administrator's every page asks whether a change is pending.
 *
 * This banner is mounted in the shell, so at a flat 2 s it was thirty requests
 * a minute from each open tab, nearly all of them answering "nothing". Quick
 * reads are needed only while a change is under way. A change this tab applies
 * announces itself at once through the X-JD-Network-Change header, and a tab
 * that comes back into view asks on arrival. The slow read covers only a change
 * applied from somewhere else, and 15 s leaves most of the 90-second window to
 * confirm it.
 */
const ACTIVE_POLL_MS = 2_000
const IDLE_POLL_MS = 15_000

/** The phases the host journal treats as finished (netx changeTerminal). */
const SETTLED_PHASES: ReadonlySet<NetworkChangeStatus["phase"]> = new Set([
  "saved",
  "confirmed",
  "recovered",
  "boot_degraded",
])

/**
 * The pending change survives navigation, polling failures and backend restarts in the host journal.
 *
 * It is drawn only when there is something to say: a change awaiting
 * confirmation, its outcome, or a status that cannot be read. With nothing
 * pending it draws nothing, so a Network page opens on its own title. The
 * switch that turns the confirmation off was its first line on all nineteen
 * Network pages; it is one row on the Network overview now
 * (`reconnect-guard.tsx`), and this component still owns what the switch
 * decides, the header every managed change is sent with.
 */
export function NetworkChangeConfirmation() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const inNetwork = usePathname().startsWith("/network")
  const [observed, setObserved] = useState<string>()
  const [active, setActive] = useState(false)
  const state = usePoll(
    async (signal) => {
      const view = await get<NetworkConfirmationView>("/network/changes/current", undefined, signal)
      if (view.change?.phase === "awaiting_confirmation") setObserved(view.change.id)
      setActive(Boolean(view.change && !SETTLED_PHASES.has(view.change.phase)))
      return view
    },
    active ? ACTIVE_POLL_MS : IDLE_POLL_MS,
    [],
    { enabled: admin },
  )
  const refresh = state.refresh
  const { enabled } = useReconnectGuard()
  const [dismissed, setDismissed] = useState<string>()
  const [verification, setVerification] = useState<{
    id: string
    challenge: string
    boundary?: BoundaryAfterVerify
  }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { confirm, dialog } = useConfirm()
  const available = state.data?.available === true
  const change = state.data?.change
  const pending = change?.phase === "awaiting_confirmation"
  const now = useNow(1000, pending)
  const cleanupPending = change?.cleanup === "pending" || change?.cleanup === "failed"
  const owned = state.data?.owned === true
  // Nobody can restore it as its owner any more, so anyone who may restore can.
  const orphaned = !owned && state.data?.orphaned === true
  // An immediate change records no owner: there is no account to name.
  const ownerAccount = Boolean(change?.ownerUserId)
  // An SSH apply rides the same journal and watchdog; only its words differ.
  const ssh = change?.subsystem === "sshd"
  const subject = ssh ? "SSH" : "Network"
  const settings = ssh ? "SSH configuration" : "network settings"
  const deadline = change?.expiresAt ? Date.parse(change.expiresAt) : 0
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))

  useEffect(() => {
    setNetworkPendingApply(admin && available && enabled)
    return () => setNetworkPendingApply(false)
  }, [admin, available, enabled])

  // The overview's switch is offered only where the host can hold a change
  // and to somebody who can apply one.
  useEffect(() => {
    setReconnectGuardAvailable(admin && available)
    return () => setReconnectGuardAvailable(false)
  }, [admin, available])

  useEffect(() => {
    const changed = (event: Event) => {
      setObserved((event as CustomEvent<string>).detail)
      setActive(true)
      refresh()
    }
    window.addEventListener("jd:network-change", changed)
    return () => window.removeEventListener("jd:network-change", changed)
  }, [refresh])

  // A hidden tab skips its reads, so without this one coming back would show
  // the state from before it was hidden until the idle read came round.
  useEffect(() => {
    if (!admin) return
    const shown = () => {
      if (document.visibilityState === "visible") refresh()
    }
    document.addEventListener("visibilitychange", shown)
    return () => document.removeEventListener("visibilitychange", shown)
  }, [admin, refresh])

  const verify = async () => {
    if (!change) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await post<{ challenge: string; boundary?: BoundaryAfterVerify }>(
        `/network/changes/${change.id}/verify`,
      )
      setVerification({ id: change.id, challenge: result.challenge, boundary: result.boundary })
      refresh()
    } catch (failure) {
      setVerification(undefined)
      setError(failure instanceof Error ? failure.message : String(failure))
      refresh()
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!change || verification?.id !== change.id) return
    setBusy(true)
    setError(undefined)
    try {
      await post(`/network/changes/${change.id}/confirm`, { challenge: verification.challenge })
      setVerification(undefined)
      refresh()
    } catch (failure) {
      setVerification(undefined)
      setError(failure instanceof Error ? failure.message : String(failure))
      refresh()
    } finally {
      setBusy(false)
    }
  }

  const recover = () => {
    if (!change) return
    const again = change.phase === "degraded"
    void confirm({
      title: `Restore previous ${settings}`,
      description: ssh
        ? `${again ? "Try the restore again" : "Undo this pending change now"}. The host will restore sshd's files captured before the apply and reload it.`
        : `${again ? "Try the restore again" : "Undo this pending change now"}. The host will restore the network and boot files captured before the apply.`,
      confirmLabel: "Restore settings",
      action: async () => {
        // Read again however it ends: a restore that fails again rewrites
        // the errors the notice lists.
        try {
          await post(`/network/changes/${change.id}/recover`)
        } finally {
          refresh()
        }
      },
    })
  }

  const cleanup = async () => {
    if (!change || !owned) return
    setBusy(true)
    setError(undefined)
    try {
      await post(`/network/changes/${change.id}/cleanup`)
      refresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      refresh()
    } finally {
      setBusy(false)
    }
  }

  if (!admin) return null
  // Settled with nothing written: the apply stopped before its write, so
  // nothing was put back either, and "restored" would be untrue.
  const unapplied = change?.phase === "recovered" && change.runtime === "not_applied"
  const restorable = (owned || orphaned) && can("destructive")
  const outcome =
    change &&
    ["recovered", "degraded", "confirmed"].includes(change.phase) &&
    dismissed !== change.id &&
    (inNetwork || observed === change.id || change.phase === "degraded" || cleanupPending)
  if (!pending && !outcome && !(observed && state.error)) return null
  return (
    <aside aria-label="Network change confirmation" className="mx-4 my-3 min-w-0">
      {pending ? (
        <Notice tone="warning" title={`${subject} change is awaiting confirmation`}>
          <p>
            {seconds > 0
              ? `The host will restore the previous ${ssh ? "SSH configuration" : "settings"} unless confirmed within ${seconds} seconds.`
              : "The recovery deadline has passed. Waiting for the host's recovery status."}
            {deadline > 0 && ` Deadline: ${new Date(deadline).toLocaleTimeString()}.`}
          </p>
          <p className="mt-1">
            {owned
              ? "Verify a new dashboard response, then explicitly confirm to keep these settings."
              : orphaned
                ? "The account that applied it can no longer confirm it, so the host restores it at the deadline."
                : "The administrator who applied this change must reconnect and confirm it."}
          </p>
          {change?.validation && <ChangeChecks validation={change.validation} />}
          {state.error && (
            <p className="mt-1">
              Reconnection failed. The last known status is shown; confirmation is unavailable.
            </p>
          )}
          {error && (
            <p role="alert" className="mt-1">
              {error}
            </p>
          )}
          {verification?.id === change.id && verification.boundary && (
            <BoundaryChanges boundary={verification.boundary} />
          )}
          {owned && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy || seconds === 0}
                onClick={() => void verify()}
              >
                Verify reconnection
              </Button>
              <Button
                size="sm"
                disabled={
                  busy || seconds === 0 || verification?.id !== change.id || Boolean(state.error)
                }
                onClick={() => void save()}
              >
                {verification?.id === change.id && (verification.boundary?.lost ?? 0) > 0
                  ? "Confirm anyway"
                  : `Confirm ${ssh ? "SSH" : "network"} change`}
              </Button>
              {can("destructive") && (
                <Button size="sm" variant="outline" disabled={busy} onClick={recover}>
                  Restore settings
                </Button>
              )}
            </div>
          )}
        </Notice>
      ) : outcome && change ? (
        <Notice
          tone={change.phase === "degraded" || cleanupPending ? "warning" : "default"}
          title={
            change.phase === "confirmed"
              ? `${subject} change confirmed`
              : unapplied
                ? `${subject} change not applied`
                : change.phase === "recovered"
                  ? `Previous ${settings} restored`
                  : `${subject} recovery incomplete`
          }
        >
          <p>
            {change.phase === "confirmed"
              ? "The applying session received and confirmed a fresh dashboard response. The settings are retained."
              : unapplied
                ? "It stopped before writing anything, so nothing needed restoring."
                : change.phase === "recovered"
                  ? `The host restored the captured ${settings}.`
                  : "Recovery could not restore every step. Further changes remain blocked."}
          </p>
          {change.recoveryErrors?.map((failure) => (
            <p key={failure} className="mt-1">
              {failure}
            </p>
          ))}
          {cleanupPending && (
            <p className="mt-1">
              The network decision is saved, but native cleanup remains incomplete. Further
              journaled changes are blocked until the owned checkpoint and recovery stages are
              cleaned.
            </p>
          )}
          {change.phase === "degraded" && (
            <p className="mt-1">
              {restorable
                ? orphaned && ownerAccount
                  ? "The host tries again at every boot. The account that applied it can no longer restore it, so restore again now."
                  : "The host tries again at every boot, or restore again now."
                : owned
                  ? "The host tries again at every boot."
                  : orphaned
                    ? "The host tries again at every boot. An administrator who may restore can restore again now."
                    : "The host tries again at every boot. The administrator who applied it can restore again now."}
            </p>
          )}
          {/* A degraded change holds every later change until a restore
              succeeds (netx keeps it unsettled, and boot recovery runs it
              again), so its owner is offered the restore here too, and any
              administrator who may restore once its owner cannot. */}
          {change.phase === "degraded" && restorable && (
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              disabled={busy || Boolean(state.error)}
              onClick={recover}
            >
              Restore again
            </Button>
          )}
          {cleanupPending && owned && can("destructive") && (
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              pending={busy}
              disabled={busy || Boolean(state.error)}
              onClick={() => void cleanup()}
            >
              Retry native cleanup
            </Button>
          )}
          {error && (
            <p role="alert" className="mt-1">
              {error}
            </p>
          )}
          {state.error && (
            <p className="mt-1">The latest status request failed; this is the last known result.</p>
          )}
          {change.phase !== "degraded" && !cleanupPending && (
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => setDismissed(change.id)}
            >
              Dismiss network outcome
            </Button>
          )}
        </Notice>
      ) : observed && state.error ? (
        <Notice tone="warning" title="Waiting for network recovery status">
          <p>
            The dashboard cannot currently read the pending change. The independent host watchdog
            remains responsible for recovery.
          </p>
        </Notice>
      ) : null}
      {dialog}
    </aside>
  )
}

/**
 * What a routing change was checked against after it applied. The reply
 * paths and anchors were guards, so reaching this state means none moved;
 * established connections are evidence, listed when the change moved them,
 * for the operator to judge before confirming.
 */
function ChangeChecks({
  validation,
}: {
  validation: NonNullable<NetworkChangeStatus["validation"]>
}) {
  const guarded = [
    validation.client && "your replies",
    validation.sourceSelected && "your replies from the address they are sent from",
    ...validation.anchors,
  ].filter(Boolean) as string[]
  return (
    <div className="mt-2 space-y-1" data-testid="network-change-checks">
      <p>
        Unchanged after the apply: {guarded.length ? guarded.join("; ") : "nothing was guarded"}.
      </p>
      <p>
        {validation.flows === 0
          ? "No established connection was open to re-check."
          : validation.moved.length === 0
            ? `None of the ${validation.flows} established connections re-checked moved.`
            : `${validation.moved.length} of ${validation.flows} established connections now leave differently:`}
      </p>
      {validation.moved.length > 0 && (
        <ul className="list-inside list-disc">
          {validation.moved.map((flow) => (
            <li key={flow.address} className="break-words">
              <span className="font-mono">{flow.address}</span>: {flow.before} → {flow.after}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
