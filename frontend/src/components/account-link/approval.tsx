"use client"

import { useState } from "react"
import { External, Slash } from "@/components/icons"
import { countdown, REQUEST_LIFETIME, scopeName } from "@/lib/account-link"
import { errorMessage } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { AccountLinkScope } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useNow } from "@/hooks/use-now"
import { Meter } from "@/components/meter"
import { Well } from "@/components/panel"
import { Notice } from "@/components/state"
import { BorderBeam } from "@/components/ui/border-beam"
import { Button } from "@/components/ui/button"

export function LinkingDisabled({
  setting,
  children,
}: {
  setting: "JD_ACCOUNT_LINK" | "JD_HUB_LINK"
  children: React.ReactNode
}) {
  return (
    <Notice icon={Slash} title={children}>
      Remove <code className="font-mono">{setting}=false</code> from{" "}
      <code className="font-mono">.env</code> or set it to <code className="font-mono">true</code>,
      then restart the dashboard.
    </Notice>
  )
}

/**
 * Only the presentation of a pending request is common. Each peer owns its
 * code, approval URL, verification details, cancellation and polling.
 */
export function Approval({
  code,
  codeSlot,
  copy,
  expiresAt,
  scope,
  fingerprint,
  approveUrl,
  label,
  onCancel,
  children,
}: {
  code: string
  codeSlot?: string
  copy: React.ReactNode
  expiresAt: string
  scope: AccountLinkScope
  fingerprint?: React.ReactNode
  approveUrl?: string
  label: string
  onCancel: () => Promise<void>
  children: React.ReactNode
}) {
  const now = useNow(1000)
  const left = countdown(expiresAt, now)
  const remaining = Math.max(0, Date.parse(expiresAt) - now)
  const [busy, setBusy] = useState(false)
  const cancel = async () => {
    setBusy(true)
    try {
      await onCancel()
    } catch (err) {
      notify.error("Could not cancel the request", errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  // An expired link becomes a button in the same place, with room for the peer name.
  const action = "h-auto min-h-(--control-h) max-w-full py-2 wrap-anywhere whitespace-normal"
  return (
    <>
      <div className="@container/approval min-w-0">
        <div
          className={cn(
            "grid min-w-0 items-end gap-x-12 gap-y-6",
            fingerprint
              ? "@5xl/approval:grid-cols-[minmax(0,22rem)_minmax(0,17rem)_minmax(0,18rem)]"
              : "@3xl/approval:grid-cols-[minmax(0,26rem)_minmax(0,22rem)]",
          )}
        >
          <div className="min-w-0 space-y-2">
            <p className="eyebrow">Code</p>
            <Well
              plain
              className="relative flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              {!left.expired && <BorderBeam duration={6} />}
              <span
                data-slot={codeSlot}
                className="min-w-0 font-mono text-2xl font-semibold tracking-widest wrap-anywhere select-all"
              >
                {code}
              </span>
              {copy}
            </Well>
          </div>
          {fingerprint}
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p className="eyebrow">Expires in</p>
              <p className="text-xs text-muted-foreground">
                Scope <span className="font-medium text-foreground">{scopeName(scope)}</span>
              </p>
            </div>
            <p
              className={cn(
                "numeric text-2xl font-semibold wrap-anywhere",
                left.expired && "text-destructive",
              )}
            >
              {left.label}
            </p>
            <Meter
              label="Time left to approve"
              value={(remaining / REQUEST_LIFETIME) * 100}
              tone={left.expired ? "danger" : remaining < 120_000 ? "warning" : "default"}
            />
          </div>
        </div>
      </div>
      {children}
      <div className="flex min-w-0 flex-wrap items-center gap-2 pt-2">
        {left.expired || !approveUrl || busy ? (
          <Button size="lg" className={action} disabled>
            {label}
            <External aria-hidden />
          </Button>
        ) : (
          <Button size="lg" className={action} asChild>
            <a href={approveUrl} target="_blank" rel="noopener noreferrer">
              {label}
              <External aria-hidden />
            </a>
          </Button>
        )}
        <Button size="lg" variant="outline" onClick={cancel} pending={busy}>
          Cancel
        </Button>
      </div>
    </>
  )
}
