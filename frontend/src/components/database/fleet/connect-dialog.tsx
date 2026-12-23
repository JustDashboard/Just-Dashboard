"use client"

import { useRef, useState } from "react"
import { get } from "@/lib/api"
import { notify } from "@/lib/toast"
import { useSessionState } from "@/lib/view-state"
import type { DbAccess, DbFleetEntry, DbPooler } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { FormNote } from "@/components/form"
import { Modal } from "@/components/modal"
import { Well } from "@/components/panel"
import { Segments } from "@/components/segments"
import type { Engine } from "@/components/database/engine"
import { ConnectionString } from "@/components/database/kit/connection-string"
import { EngineMark } from "@/components/database/kit/engine-mark"
import {
  connectFormats,
  connectSnippet,
  connectTargets,
  holdsSecret,
  maskedParts,
  pooledTargets,
  revealedParts,
  type ConnectTargetId,
} from "@/components/database/shell/connection-string"

/**
 * The connection string hub, opened from a card's menu on the control center
 * so an operator does not have to leave the list just to grab a URL or snippet.
 *
 * Uses the same masked-first construction as `ConnectPopover`: opening reveals
 * nothing and audits nothing, and Show or Copy reads the real string from the
 * audited `GET /databases/{id}/url` route only for an administrator.
 */
export function ConnectDialog({
  entry,
  engine,
  admin,
  onClose,
}: {
  entry: DbFleetEntry
  engine: Engine
  admin: boolean
  onClose: () => void
}) {
  const [from, setFrom] = useState<ConnectTargetId>("host")
  const [through, setThrough] = useState<"direct" | "pooler">("direct")
  const [format, setFormat] = useSessionState("databases.connect.format", "url")
  const [shown, setShown] = useState<Partial<Record<string, string>>>({})
  const [busy, setBusy] = useState(false)
  const closed = useRef(false)

  const access = usePoll(
    (signal) => get<DbAccess>(`/databases/${entry.id}/access`, undefined, signal),
    0,
    [entry.id],
    { enabled: admin && engine.can("server") },
  )

  const pooler = usePoll(
    (signal) => get<DbPooler>(`/databases/${entry.id}/pooler`, undefined, signal),
    0,
    [entry.id],
    { enabled: engine.can("pooler") },
  )

  const pooled = pooler.data?.enabled ? pooler.data : undefined
  const pooledNow = through === "pooler" && pooled !== undefined
  const targets =
    pooledNow && pooled
      ? pooledTargets(entry, pooled, access.data)
      : connectTargets(entry, engine, access.data)
  const target = targets.find((t) => t.id === from) ?? targets[0]
  const shownKey = `${pooledNow ? "pooler" : "direct"}:${target.id}`
  const formats = connectFormats(engine)
  const shape = formats.some((f) => f.id === format) ? format : "url"

  const masked = maskedParts(entry, engine, target)
  const real = shown[shownKey]
  const text = connectSnippet(engine, real ? revealedParts(masked, engine, real) : masked, shape)
  const secret = holdsSecret(connectSnippet(engine, masked, shape))

  const read = async () => {
    const { url } = await get<{ url: string }>(`/databases/${entry.id}/url`, {
      target: target.id,
      pooled: pooledNow ? 1 : undefined,
    })
    return closed.current ? null : url
  }

  const reveal = async () => {
    if (real) {
      setShown((s) => ({ ...s, [shownKey]: undefined }))
      return
    }
    setBusy(true)
    try {
      const url = await read()
      if (url !== null) setShown((s) => ({ ...s, [shownKey]: url }))
    } catch (err) {
      notify.error("Could not read the connection string", err)
    } finally {
      setBusy(false)
    }
  }

  const copied = async () => {
    if (!secret) return text
    setBusy(true)
    try {
      const url = real ?? (await read())
      return url === null ? null : connectSnippet(engine, revealedParts(masked, engine, url), shape)
    } catch (err) {
      notify.error("Could not read the connection string", err)
      return null
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onOpenChange={(next) => {
        if (!next) {
          closed.current = true
          onClose()
        }
      }}
      title={`Connect to ${entry.name}`}
      size="md"
    >
      <div data-slot="connect-dialog" className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <EngineMark engine={engine} size="sm" />
          <div className="min-w-0">
            <p className="truncate text-body font-medium">{entry.name}</p>
            <p className="truncate text-hint text-muted-foreground">
              {engine.label}
              {entry.versionNumber ? ` ${entry.versionNumber}` : ""}
              {entry.user ? ` · as ${entry.user}` : ""}
            </p>
          </div>
        </div>

        {pooled && (
          <Segments
            label="Connect through"
            value={through}
            onChange={setThrough}
            options={[
              { value: "direct", label: "The database" },
              { value: "pooler", label: "The pooler" },
            ]}
            fill
          />
        )}

        {targets.length > 1 && (
          <Segments
            label="Connect from"
            value={target.id}
            options={targets.map((t) => ({ value: t.id, label: t.label }))}
            onChange={setFrom}
            fill
          />
        )}

        {target.unavailable ? (
          <Well plain className="text-hint leading-relaxed text-muted-foreground">
            {target.unavailable}
          </Well>
        ) : (
          <>
            <ConnectionString
              formats={formats}
              shape={shape}
              onShape={setFormat}
              text={text}
              muted={!real}
              copy={admin || !secret}
              onCopy={copied}
              busy={busy}
              reveal={admin && secret ? { shown: Boolean(real), onToggle: reveal } : undefined}
            />
            <p className="text-hint text-pretty text-muted-foreground">
              {target.note}
              {secret && !admin && " Only an administrator can show or copy the password."}
            </p>
            {target.warning && <FormNote tone="warning">{target.warning}</FormNote>}
          </>
        )}
      </div>
    </Modal>
  )
}
