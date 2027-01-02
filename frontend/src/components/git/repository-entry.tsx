import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** A checkout destination or remote has two identifiers. Its commands end the
 * row, as in every other list, and go under them only where the row is too
 * narrow for both: the smallest phone, or a phone at double text. */
export function RepositoryEntry({
  name,
  children,
  actions,
  className,
}: {
  name: string
  children: ReactNode
  actions?: ReactNode
  /** The sides, for a list whose own box has no padding: a dialog's body
   * insets the entry already, a pane drawn to its edges does not. */
  className?: string
}) {
  return (
    <li className={cn("@container/entry min-w-0 py-3", className)}>
      <div className="flex min-w-0 flex-col gap-2 @xs/entry:flex-row @xs/entry:items-center">
        <div className="min-w-0 flex-1 space-y-1 text-hint wrap-anywhere text-muted-foreground">
          <p className="font-id text-body font-medium text-foreground">{name}</p>
          {children}
        </div>
        {actions && (
          <div className="flex shrink-0 flex-wrap items-center gap-3 pointer-coarse:min-h-11">
            {actions}
          </div>
        )}
      </div>
    </li>
  )
}
