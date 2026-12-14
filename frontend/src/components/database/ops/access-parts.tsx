"use client"

import { useState } from "react"
import { Copy } from "@/components/icons"
import { copyText } from "@/lib/clipboard"
import { cn } from "@/lib/utils"
import { InitialsMark } from "@/components/user-avatar"
import { FormNote } from "@/components/form"
import { SecretField as SharedSecretField } from "@/components/secret-field"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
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
    <span className={cn("font-mono text-xs", className)}>
      <span style={{ color: nameHue(name) }}>{name}</span>
      {host && <span className="text-muted-foreground">@{host}</span>}
    </span>
  )
}

/**
 * The name as an account's own page titles it. A block that truncates on a phone, as
 * it already is in the header's flex title from `sm` up: left inline there, a 16px mono
 * name rides the baseline of the header's 18px line, which sets it a pixel and a half
 * under the row's centre and makes the line a pixel taller than its 24.
 */
export const ACCOUNT_TITLE = "text-title max-sm:block max-sm:truncate"

/** @deprecated use `SecretField` from `@/components/secret-field`. */
export const SecretField = SharedSecretField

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
        The password is shown here once. The server keeps only a hash of it, and so does nobody
        else: copy it, or the string below, before closing.
      </Notice>
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md bg-surface-sunken px-3 py-2 font-mono text-xs">
          {password}
        </code>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void copyText(password, "Password copied")}
        >
          <Copy />
          Copy password
        </Button>
      </div>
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
