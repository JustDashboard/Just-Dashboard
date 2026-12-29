"use client"

import { useState } from "react"
import { Linked } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ConnectDetails } from "@/components/database/connect/connect-details"
import { useDatabase } from "@/components/database/shell/database-context"
import { useDatabases } from "@/components/database/shell/databases-context"

/**
 * Connect: the string an application is given, where it is asked for.
 *
 * After the first day this is what an operator opens a database's page to
 * get, so it is one press from every page of the database rather than a
 * panel on one of them. It asks the two questions a string depends on — where
 * the program runs (on this server, in a container linked to the database, or
 * anywhere) and what will read it (a URL, an `.env` line, the engine's own
 * shell, a client library) — and draws the answer with the password hidden.
 *
 * The hidden one is built from what the page already holds, so opening the
 * popover reveals nothing and audits nothing. Show and Copy read the real
 * string from `GET /databases/{id}/url`, which only an administrator may call
 * and which is recorded each time; for any other role those two controls are
 * not drawn. A shape that holds no password — a shell that asks for it, a
 * file's path — is copied as it stands by anyone.
 */
export function ConnectPopover({ className }: { className?: string }) {
  const { conn, engine } = useDatabase()
  const { admin } = useDatabases()
  const [open, setOpen] = useState(false)
  return (
    <Popover phoneTitle="Connect" open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className={className}>
          <Linked className="size-3.5" />
          {/* On a phone the strip has room for the glyph alone. */}
          <span className="max-sm:sr-only">Connect</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        data-slot="connect-popover"
        className="flex w-[30rem] max-w-[calc(100vw-1.5rem)] flex-col gap-3 rounded-lg p-3"
      >
        {/* Drop the revealed string as soon as dismissal starts. Radix keeps
            the surface itself mounted while the exit animation plays. */}
        {open && <ConnectDetails key={conn.id} conn={conn} engine={engine} admin={admin} />}
      </PopoverContent>
    </Popover>
  )
}
