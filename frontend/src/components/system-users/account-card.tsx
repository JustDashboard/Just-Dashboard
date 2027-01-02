"use client"

import { ChoiceRow } from "@/components/choice-row"
import { accountHref } from "@/components/system-users/access"
import { AccountMark } from "@/components/system-users/marks"
import type { SystemUser } from "@/lib/types"
import { cn } from "@/lib/utils"

/** The same account link in the host list and on a group, even for a member known only by name. */
export function AccountCard({
  user,
  selection,
  ...props
}: {
  user: Pick<SystemUser, "username" | "system" | "uid"> &
    Partial<Pick<SystemUser, "disabled" | "comment">>
  selection?: React.ReactNode
} & Pick<
  React.ComponentProps<typeof ChoiceRow>,
  "trailing" | "actions" | "children" | "className"
>) {
  return (
    <ChoiceRow
      wrapTitle
      href={accountHref(user.username)}
      verb={`Open ${user.username}`}
      leading={
        <span className="flex items-center gap-3">
          {selection}
          <AccountMark user={user} />
        </span>
      }
      title={
        <span className={cn("font-mono", user.disabled && "text-muted-foreground")}>
          {user.username}
        </span>
      }
      description={
        user.uid >= 0 && (
          <>
            <span className="numeric font-mono">uid {user.uid}</span>
            {user.comment && user.comment !== user.username && ` · ${user.comment}`}
          </>
        )
      }
      {...props}
    />
  )
}
