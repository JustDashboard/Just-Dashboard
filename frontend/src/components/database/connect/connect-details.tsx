"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { get } from "@/lib/api"
import { notify } from "@/lib/toast"
import { useSessionState } from "@/lib/view-state"
import type { DbAccess, DbConnection, DbPooler } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { FormNote } from "@/components/form"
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
  type ConnectTarget,
  type ConnectTargetId,
} from "@/components/database/shell/connection-string"

/** One opening, in either the fleet dialog or a database's anchored popover.
 * Only the client's preferred format outlives it. Neither discovery request
 * reads the audited URL. The connection ID is the owner's React key. */
export function ConnectDetails({
  conn,
  engine,
  admin,
  version,
}: {
  conn: DbConnection
  engine: Engine
  admin: boolean
  version?: string
}) {
  const [from, setFrom] = useState<ConnectTargetId>("host")
  const [through, setThrough] = useState<"direct" | "pooler">("direct")
  const [format, setFormat] = useSessionState("databases.connect.format", "url")
  // Where the server is published is an administrator's reading, asked for
  // only while the control is open.
  const access = usePoll(
    (signal) => get<DbAccess>(`/databases/${conn.id}/access`, undefined, signal),
    0,
    [conn.id],
    { enabled: admin && engine.can("server") },
  )

  // The pooler is any role's to read; a database without one has one string.
  const pooler = usePoll(
    (signal) => get<DbPooler>(`/databases/${conn.id}/pooler`, undefined, signal),
    0,
    [conn.id],
    { enabled: engine.can("pooler") },
  )
  const pooled = pooler.data?.enabled ? pooler.data : undefined
  const pooledNow = through === "pooler" && pooled !== undefined
  const targets =
    pooledNow && pooled
      ? pooledTargets(conn, pooled, access.data)
      : connectTargets(conn, engine, access.data)
  const target = targets.find((t) => t.id === from) ?? targets[0]

  return (
    <>
      <div className="flex min-w-0 items-center gap-2.5">
        <EngineMark engine={engine} size="sm" />
        <div className="min-w-0">
          <p className="text-body font-medium wrap-anywhere">{conn.name}</p>
          <p className="text-hint wrap-anywhere text-muted-foreground">
            {engine.label}
            {version ? ` ${version}` : ""}
            {conn.user ? ` · as ${conn.user}` : ""}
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
          fill="auto"
        />
      )}

      {targets.length > 1 && (
        <Segments
          label="Connect from"
          value={target.id}
          options={targets.map((t) => ({ value: t.id, label: t.label }))}
          onChange={setFrom}
          fill="auto"
        />
      )}

      {target.unavailable ? (
        <Well plain className="text-hint leading-relaxed text-muted-foreground">
          {target.unavailable}
        </Well>
      ) : (
        <TargetString
          key={JSON.stringify([
            admin,
            pooledNow,
            target.id,
            target.host,
            target.port,
            target.sslmode,
            conn.user,
            conn.database,
          ])}
          conn={conn}
          engine={engine}
          admin={admin}
          target={target}
          pooled={pooledNow}
          format={format}
          onFormat={setFormat}
        />
      )}
    </>
  )
}

/** The revealed URL belongs to exactly one target. Changing the target or
 * permissions unmounts it, even when the next target is also called "host".
 * An explicit reveal can change shape. A pending read cannot follow a change
 * of shape or a closed overlay onto the screen or clipboard. */
function TargetString({
  conn,
  engine,
  admin,
  target,
  pooled,
  format,
  onFormat,
}: {
  conn: DbConnection
  engine: Engine
  admin: boolean
  target: ConnectTarget
  pooled: boolean
  format: string
  onFormat: (format: string) => void
}) {
  const formats = connectFormats(engine)
  const shape = formats.some((f) => f.id === format) ? format : "url"
  const masked = maskedParts(conn, engine, target)
  const preview = connectSnippet(engine, masked, shape)
  const secret = holdsSecret(preview)
  const [real, setReal] = useState<string>()
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  useLayoutEffect(
    () => () => {
      request.current++
    },
    [],
  )

  const snippet = (url: string) => connectSnippet(engine, revealedParts(masked, engine, url), shape)
  const read = async () => {
    if (!admin || !secret || busy) return null
    const asked = ++request.current
    setBusy(true)
    try {
      const { url } = await get<{ url: string }>(`/databases/${conn.id}/url`, {
        target: target.id,
        pooled: pooled ? 1 : undefined,
      })
      return asked === request.current ? url : null
    } catch (err) {
      if (asked === request.current) notify.error("Could not read the connection string", err)
      return null
    } finally {
      if (asked === request.current) setBusy(false)
    }
  }
  const reveal = async () => {
    if (real) setReal(undefined)
    else {
      const url = await read()
      if (url !== null) setReal(url)
    }
  }
  const copied = async () => {
    if (!secret) return preview
    const url = real ?? (await read())
    return url === null ? null : snippet(url)
  }
  return (
    <>
      <ConnectionString
        formats={formats}
        shape={shape}
        onShape={(next) => {
          request.current++
          setBusy(false)
          onFormat(next)
        }}
        text={secret && real ? snippet(real) : preview}
        muted={secret && !real}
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
  )
}
