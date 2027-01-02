"use client"

import { useState } from "react"
import { Warning } from "@/components/icons"
import { siteHost } from "@/lib/account-link"
import { errorMessage } from "@/lib/api"
import type { AccountLinkScope, AccountLinkStatus } from "@/lib/types"
import { Approval } from "@/components/account-link/approval"
import { ScopeCards } from "@/components/account-link/scope-cards"
import { ShellWords } from "@/components/code"
import { Section } from "@/components/section"
import { Well } from "@/components/panel"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/copy"

/** The same flow from a terminal; one code path on the backend, so the same approval below. */
const TERMINAL_COMMAND = "sudo ./scripts/manage.sh link"

/**
 * Linking, before it is done: the scope to link with and the button that starts it, then — once a
 * request exists — the code to approve it with and the minutes left to do so.
 *
 * The scope being chosen is the page's, because the picture over this and the list under it both
 * follow it.
 */
export function LinkPanel({
  status,
  scope,
  addresses,
  onScope,
  onBegin,
  onCancel,
  className,
}: {
  status: AccountLinkStatus
  scope: AccountLinkScope
  /**
   * App domains are on here, so the approval page can give this server an address for its
   * apps, which it then claims by itself (AUTOCLAIM.md).
   */
  addresses?: boolean
  onScope: (scope: AccountLinkScope) => void
  onBegin: (scope: AccountLinkScope) => Promise<void>
  onCancel: () => Promise<void>
  className?: string
}) {
  const note = addresses ? <AddressNote host={siteHost(status.siteUrl)} /> : null
  if (status.state === "pending" && status.request) {
    return (
      <Waiting
        status={status}
        request={status.request}
        note={note}
        onCancel={onCancel}
        className={className}
      />
    )
  }
  return (
    <Choose scope={scope} note={note} onScope={onScope} onBegin={onBegin} className={className} />
  )
}

/** The one line that says where this server's app address is chosen. */
function AddressNote({ host }: { host: string }) {
  return (
    <p className="text-xs text-muted-foreground">
      When you approve the link on {host}, you can give this server an address for its apps there.
    </p>
  )
}

function Choose({
  scope,
  note,
  onScope,
  onBegin,
  className,
}: {
  scope: AccountLinkScope
  note: React.ReactNode
  onScope: (scope: AccountLinkScope) => void
  onBegin: (scope: AccountLinkScope) => Promise<void>
  className?: string
}) {
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string>()

  const link = async () => {
    setBusy(true)
    setRefusal(undefined)
    try {
      await onBegin(scope)
    } catch (err) {
      setRefusal(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Choose what the site can do" className={className}>
      <ScopeCards value={scope} onChange={onScope} disabled={busy} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-4 pt-2">
        <Button size="lg" onClick={link} pending={busy}>
          Link this server
        </Button>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-xs text-muted-foreground">or from a terminal</span>
          <Well className="flex min-w-0 items-center gap-3 py-1.5 pr-1.5 pl-3">
            <span className="min-w-0 wrap-anywhere">
              <span aria-hidden className="text-faint select-none">
                ${" "}
              </span>
              <ShellWords command={TERMINAL_COMMAND} />
            </span>
            <CopyButton label="Copy command" text={TERMINAL_COMMAND} />
          </Well>
        </div>
      </div>
      {note}
      {refusal && (
        <div role="alert">
          <Notice tone="danger" icon={Warning} title="Could not start linking">
            {refusal}
          </Notice>
        </div>
      )}
    </Section>
  )
}

function Waiting({
  status,
  request,
  note,
  onCancel,
  className,
}: {
  status: AccountLinkStatus
  request: NonNullable<AccountLinkStatus["request"]>
  note: React.ReactNode
  onCancel: () => Promise<void>
  className?: string
}) {
  const host = siteHost(status.siteUrl)
  return (
    <Section title={`Approve this server on ${host}`} className={className}>
      <Approval
        key={request.userCode}
        code={request.userCode}
        copy={<CopyButton label="Copy code" text={request.userCode} />}
        expiresAt={request.expiresAt}
        scope={request.scope}
        approveUrl={request.approveUrl}
        label={`Approve on ${host}`}
        onCancel={onCancel}
      >
        {status.fingerprint && (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {host} shows this server&apos;s fingerprint,{" "}
            <span className="font-mono text-foreground">{status.fingerprint}</span>, before you
            approve. Check that it matches.
          </p>
        )}
        {note}
      </Approval>
    </Section>
  )
}
