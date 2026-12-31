"use client"

import { useState } from "react"
import { CredentialValue } from "@/components/credential-value"
import { cn } from "@/lib/utils"
import { InitialsMark } from "@/components/user-avatar"
import { FormNote } from "@/components/form"
import { Notice } from "@/components/state"
import { nameHue } from "@/components/database/home/kinds"
import { ConnectionString } from "@/components/database/kit/connection-string"
import { connectFormats, connectSnippet } from "@/components/database/shell/connection-string"
import { useDatabase } from "@/components/database/shell/database-context"

/** An account drawn from its name: square initials in the name's own hue. */
export function AccountMark({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  return <InitialsMark name={name} size={size} />
}

/** An account's name in its hue — the same one its mark has — with its host quiet after it. */
export function AccountName({
  name,
  host,
  className,
}: {
  name: string
  host?: string
  className?: string
}) {
  return (
    <span className={cn("font-id text-xs", className)}>
      <NameAt name={name} host={host} />
    </span>
  )
}

/**
 * The name as an account's own page titles it: at the size its identity line sets, which
 * is the page's name, and in ink like every page's name: the mark beside it has the hue. A
 * block that truncates on a phone, as it already is in the header's flex title from `sm` up.
 */
export function AccountTitle({ name, host }: { name: string; host?: string }) {
  return (
    <span className="font-id max-sm:block max-sm:truncate">
      {name}
      <AtHost host={host} />
    </span>
  )
}

/** The name in its own hue, and the host it signs in from in the quiet ink. */
function NameAt({ name, host }: { name: string; host?: string }) {
  return (
    <>
      <span style={{ color: nameHue(name) }}>{name}</span>
      <AtHost host={host} />
    </>
  )
}

function AtHost({ host }: { host?: string }) {
  return host ? <span className="text-muted-foreground">@{host}</span> : null
}

/**
 * How a program connects as one account: the string in the shapes the
 * Connect panel offers — a URL, a line of an `.env` file, the engine's own
 * shell, a client library's few lines — with the account's password in it.
 */
export function AccountSnippet({
  dsn,
  user,
  database,
}: {
  /** The connection string as the driver takes it. */
  dsn: string
  user: string
  database: string
}) {
  const { conn, engine } = useDatabase()
  const formats = connectFormats(engine)
  const [format, setFormat] = useState(formats[0]?.id ?? "url")
  const snippet = connectSnippet(
    engine,
    { url: engine.url(dsn), host: conn.host, port: conn.port, user, database },
    format,
  )
  return (
    <div data-slot="account-snippet">
      <ConnectionString formats={formats} shape={format} onShape={setFormat} text={snippet} />
    </div>
  )
}

/**
 * The last step of making an account or changing its password: the secret,
 * shown once, with the string a program connects with. Nothing keeps the
 * password after this — the server stores a hash — so the dialog stays until
 * the reader says it is saved.
 */
export function SecretShown({
  title,
  password,
  dsn,
  user,
  database,
  notes,
}: {
  title: string
  password: string
  dsn: string
  user: string
  database: string
  /** What else the server said about what it did. */
  notes?: string[]
}) {
  return (
    <div className="space-y-4" data-slot="secret-shown">
      <Notice tone="success" title={title}>
        Copy the password or connection string now. You cannot see this password again.
      </Notice>
      <CredentialValue label="Password" value={password} />
      <div className="space-y-1.5">
        <p className="text-body font-medium">Connect as {user}</p>
        <AccountSnippet dsn={dsn} user={user} database={database} />
        <FormNote>
          The address is the one this dashboard dials, and the string carries none of the options
          this connection is saved with — a TLS mode, a replica set: add the ones the server asks
          for. From another machine, use the address Connect gives for it.
        </FormNote>
      </div>
      {notes?.map((note) => (
        <FormNote key={note}>{note}</FormNote>
      ))}
    </div>
  )
}
