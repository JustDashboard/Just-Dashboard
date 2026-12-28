"use client"

import { useState } from "react"
import { Heart, RefreshClockwise, Warning } from "@/components/icons"
import { commandWords, heartbeatStale, scopeName } from "@/lib/account-link"
import { errorMessage } from "@/lib/api"
import { calendarDate, relativeTime, timestamp } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { AccountLinkScope, AccountLinkStatus, AppDomainUse } from "@/lib/types"
import { useNow } from "@/hooks/use-now"
import {
  ACTIVITY_ROW as ROW,
  COMMAND_STATUS,
  MarkTile,
  commandMark,
} from "@/components/account-link/marks"
import { Detail, DetailList } from "@/components/detail-list"
import { ScopeCards } from "@/components/account-link/scope-cards"
import { useConfirm } from "@/components/confirm-dialog"
import { Section } from "@/components/section"
import { Row, RowList } from "@/components/row-list"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { VerbMenu } from "@/components/verbs"

type Link = NonNullable<AccountLinkStatus["link"]>

/**
 * What the link has been doing: the heartbeat this server sends, and the last thing the site
 * asked it to do. They were two of three figures in a row of tiles, with the third — when the link
 * was made — already the identity line's; as rows they carry the state as a `Status` at their far
 * end, which is where every other page in the product says whether a thing is working.
 */
export function Activity({
  link,
  site,
  className,
}: {
  link: Link
  site: string
  className?: string
}) {
  const now = useNow(10_000)
  const stale = heartbeatStale(link.lastHeartbeatAt, now)
  const command = link.lastCommand
  const sender = command?.issuedBy.replace(/^account:/, "")

  return (
    <Section title="Activity" className={className}>
      {link.lastError && (
        <Notice tone="warning" icon={Warning} title={`The last exchange with ${site} failed`}>
          {link.lastError}
        </Notice>
      )}
      <RowList>
        <Row
          className={ROW}
          leading={<MarkTile mark={{ glyph: Heart, hue: "var(--tag-green)" }} />}
          title="Heartbeat"
          subtitle={
            link.lastHeartbeatAt
              ? `Last sent ${relativeTime(link.lastHeartbeatAt)} · ${timestamp(link.lastHeartbeatAt)}`
              : "Sent every 30 seconds"
          }
          trailing={
            link.lastError ? (
              <Status tone="warning" label="Not reaching the site" />
            ) : stale ? (
              <Status tone="warning" label="Gone quiet" />
            ) : link.lastHeartbeatAt ? (
              <Status tone="running" label="Sending" live />
            ) : (
              <Status tone="stopped" label="Not yet" />
            )
          }
        />
        {command ? (
          <Row
            className={ROW}
            leading={<MarkTile mark={commandMark(command.kind)} />}
            title={commandWords(command.kind)}
            subtitle={`Last command · ${sender} · ${relativeTime(command.at)}`}
            trailing={
              <Status
                tone={COMMAND_STATUS[command.status].tone}
                label={COMMAND_STATUS[command.status].label}
              />
            }
          />
        ) : (
          <Row
            className={ROW}
            leading={<MarkTile mark={{ glyph: RefreshClockwise, hue: "var(--tag-blue)" }} />}
            title="No commands yet"
            subtitle={`What ${site} asks this server to do shows up here`}
          />
        )}
      </RowList>
    </Section>
  )
}

/** The scope in force, as the same cards that chose it, and the command that changes it. */
export function ScopeSection({
  scope,
  onChange,
  className,
}: {
  scope: AccountLinkScope
  onChange: (scope: AccountLinkScope) => Promise<void>
  className?: string
}) {
  // Null follows the server, so a scope changed from the terminal or the site shows up here.
  const [pick, setPick] = useState<AccountLinkScope | null>(null)
  const [busy, setBusy] = useState(false)
  const draft = pick ?? scope

  const apply = async () => {
    setBusy(true)
    try {
      await onChange(draft)
      setPick(null)
      notify.success(`Scope is now ${scopeName(draft)}`)
    } catch (err) {
      notify.error("Could not change the scope", errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      title="Scope"
      className={className}
      actions={
        <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>Now {scopeName(scope)}</span>
          {draft !== scope && <span className="text-foreground">Proposed {scopeName(draft)}</span>}
        </span>
      }
    >
      <ScopeCards value={draft} onChange={setPick} disabled={busy} />
      {draft !== scope && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            className="h-auto min-h-(--control-h) max-w-full py-2 wrap-anywhere whitespace-normal"
            onClick={apply}
            pending={busy}
          >
            Change to {scopeName(draft)}
          </Button>
          <Button variant="ghost" onClick={() => setPick(null)} disabled={busy}>
            Discard
          </Button>
        </div>
      )}
    </Section>
  )
}

/**
 * This server's key and the peer's keys it has pinned, so a person can compare them with what the
 * site — or the hub, on Settings → Hub — shows.
 */
export function Keys({
  fingerprint,
  siteKeys,
  keyLabel = "Site key",
  className,
}: {
  fingerprint?: string
  siteKeys: Link["siteKeys"]
  keyLabel?: string
  className?: string
}) {
  return (
    <Section title="Keys" className={className}>
      <DetailList ruled stackOnNarrow labelWidth="fixed" size="body">
        {fingerprint && (
          <Detail label="This server" mono className="break-words">
            {fingerprint}
          </Detail>
        )}
        {siteKeys.map((key) => (
          <Detail key={key.kid} label={keyLabel} mono className="break-words">
            {key.fingerprint}
            <span className="block text-hint text-muted-foreground">
              {key.notAfter ? `${key.kid} · valid until ${calendarDate(key.notAfter)}` : key.kid}
            </span>
          </Detail>
        ))}
      </DetailList>
    </Section>
  )
}

export function LinkSync({
  site,
  onSync,
}: {
  site: string
  onSync: () => Promise<AccountLinkStatus>
}) {
  const [syncing, setSyncing] = useState(false)

  const sync = async () => {
    setSyncing(true)
    try {
      const next = await onSync()
      if (next.link?.lastError) notify.error(`Could not reach ${site}`, next.link.lastError)
      else notify.success(`Heartbeat sent to ${site}`)
    } catch (err) {
      notify.error("Could not sync", errorMessage(err))
    } finally {
      setSyncing(false)
    }
  }

  return (
    <Button variant="outline" size="sm" onClick={sync} pending={syncing}>
      <RefreshClockwise />
      Sync now
    </Button>
  )
}

/**
 * Unlinking also releases this server's just-dashboard.com address on the site, so when
 * deployments use it the confirmation names them: their names stop resolving.
 */
export function LinkMenu({
  site,
  owner,
  appDomain,
  onUnlink,
}: {
  site: string
  owner: string
  /** The address this server holds, and the deployment names under it. */
  appDomain?: { hostname: string; usedBy: AppDomainUse[] }
  onUnlink: () => Promise<void>
}) {
  const { confirm, dialog } = useConfirm()
  const askUnlink = () =>
    confirm({
      title: "Unlink this server",
      confirmLabel: "Unlink",
      description: (
        <>
          <p>This server stops sending snapshots to {site} and ignores every command from it.</p>
          {appDomain && appDomain.usedBy.length > 0 && (
            <div className="space-y-1.5">
              <p>
                {site} also releases {appDomain.hostname}, so{" "}
                {appDomain.usedBy.length === 1 ? "this name stops" : "these names stop"} resolving:
              </p>
              <ul aria-label="Names that stop resolving" className="space-y-0.5">
                {appDomain.usedBy.map((use) => (
                  <li
                    key={`${use.environmentId}-${use.hostname}`}
                    className="min-w-0 wrap-anywhere"
                  >
                    <span className="font-mono">{use.hostname}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {use.project} · {use.environment}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-muted-foreground">
            Linked to {owner}. To use the site with this server again, link it again.
          </p>
        </>
      ),
      action: async () => {
        await onUnlink()
        notify.success(`Unlinked from ${site}`)
        return "reported"
      },
    })

  return (
    <>
      {dialog}
      <VerbMenu
        label={`More actions for ${site}`}
        verbs={[{ key: "unlink", label: "Unlink", danger: true, run: askUnlink }]}
      />
    </>
  )
}
