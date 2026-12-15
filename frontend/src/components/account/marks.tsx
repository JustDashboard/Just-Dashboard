"use client"

import { relativeTime } from "@/lib/format"
import type { ApiToken, SessionInfo } from "@/lib/types"
import { cn } from "@/lib/utils"
import { activeNow } from "@/components/account/access"

/** What a session is doing, green while it is open. */
export function SessionState({ session, now }: { session: SessionInfo; now: number }) {
  const open = session.current || activeNow(session, now)
  return (
    <span className={cn(open && "text-success")}>
      {session.current
        ? "this device"
        : open
          ? "active now"
          : `seen ${relativeTime(session.lastSeenAt)}`}
    </span>
  )
}

/** When a key was last called and when it stops. */
export function keyHint(token: ApiToken) {
  return [
    token.lastUsedAt ? `used ${relativeTime(token.lastUsedAt)}` : "never used",
    token.expiresAt && `expires ${relativeTime(token.expiresAt)}`,
  ]
    .filter(Boolean)
    .join(" · ")
}
