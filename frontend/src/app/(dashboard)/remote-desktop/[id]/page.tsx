"use client"

import { useEffect } from "react"
import { useParams, useSearchParams } from "next/navigation"
import { useHeldSessions } from "@/components/remote-desktop/held-sessions"
import { RemoteDesktopNeedsAdmin } from "@/components/remote-desktop/needs-admin"
import { useAuth } from "@/hooks/use-auth"
import { sessionMode } from "@/lib/remote-desktop"

/**
 * A computer's session is drawn by the shell (`HeldSessionsHost`), which keeps
 * it connected while other pages are up. This page only names it: the
 * computer, and the mode when the address asks for one; without one, a
 * session already open keeps its own.
 *
 * An account that may not administer the server holds nothing: the session
 * reads its computer and the stream through the administrator's routes, so it
 * is told so, as the overview tells it, and nothing is asked.
 */
export default function RemoteSessionPage() {
  const { id } = useParams<{ id: string }>()
  const asked = useSearchParams().get("mode")
  const { hold } = useHeldSessions()
  const admin = useAuth().can("system.admin")
  useEffect(() => {
    if (admin) hold(id, asked === null ? null : sessionMode(asked))
  }, [admin, id, asked, hold])
  return admin ? null : <RemoteDesktopNeedsAdmin />
}
