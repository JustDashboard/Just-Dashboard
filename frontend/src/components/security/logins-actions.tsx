"use client"

import { useState } from "react"
import { post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { LoginSession } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { blockAddress } from "@/components/security/address-verbs"
import { sessionEndPath, sessionFrom } from "@/components/security/logins-reading"
import { InitialsMark } from "@/components/user-avatar"

/**
 * The two things the Logins page does to what it shows: end a session and
 * block an address. Each is one hook, so a finding's button and a table row's
 * run the same confirmation and the same request.
 */

/**
 * Ending a session hangs it up through logind (or HUPs its leader). The route
 * is behind both `system.admin` and `destructive`, so a role with one of them
 * is not offered a verb the server refuses. The confirmation names the
 * account and where it is held from, and says so when it is the reader's own
 * session or one of this dashboard's terminals.
 */
export function useEndSession(onEnded: () => void) {
  const { can } = useAuth()
  const may = can("system.admin") && can("destructive")
  const { confirm, dialog } = useConfirm()
  const end = (session: LoginSession) => {
    const from = sessionFrom(session)
    return confirm({
      title: `End ${session.user}'s session`,
      confirmLabel: "End",
      subject: {
        mark: <InitialsMark name={session.user} size="md" />,
        name: <span className="font-mono">{session.user}</span>,
        facts: (
          <span className="font-mono">
            {from}
            {session.tty ? ` · ${session.tty}` : ""}
          </span>
        ),
      },
      // "Your address", not "yours": the address is all the server knows, and
      // somebody else behind the same NAT shares it.
      description: session.you ? (
        <p>
          This session comes from your address. If it is yours, ending it closes the shell you are
          typing in.
        </p>
      ) : session.how === "dashboard" ? (
        <p>This is one of this dashboard&rsquo;s own terminals. Its tab closes with it.</p>
      ) : (
        <p>
          {session.user} on {session.tty || "this server"} from {from} is signed out. Whatever runs
          in its foreground stops with it.
        </p>
      ),
      action: async () => {
        const path = sessionEndPath(session)
        if (!path) return
        try {
          await post(path, {})
        } catch (err) {
          // Refused or gone already (404), or still open (409): the list is
          // read again either way, so a row that has ended does not stay.
          onEnded()
          throw err
        }
        notify.success(`${session.user}'s session ended`)
        onEnded()
      },
    })
  }
  return { may, end, dialog }
}

/**
 * Blocking an address adds a deny rule in front of every allow. A blocked
 * address is held as blocked from the moment the rule is in, not from the
 * firewall's next read.
 */
export function useBlockAddress(onBlocked: () => void) {
  const { can } = useAuth()
  const may = can("system.admin")
  const [blocking, setBlocking] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<string[]>([])
  const block = async (ip: string) => {
    if (blocking) return
    setBlocking(ip)
    try {
      await blockAddress(ip, "failed logins")
      setBlocked((held) => [...held, ip])
      notify.success(`${ip} blocked at the firewall`)
      onBlocked()
    } catch (err) {
      notify.error("Could not add the rule", err)
    } finally {
      setBlocking(null)
    }
  }
  return { may, block, blocking, blocked }
}
