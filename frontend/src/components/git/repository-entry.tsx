import type { ReactNode } from "react"

/** A checkout destination or remote has two identifiers. Let both wrap before
 * its commands take any space away from them in a narrow list. */
export function RepositoryEntry({
  name,
  children,
  actions,
}: {
  name: string
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <li className="@container/entry min-w-0 py-3">
      <div className="flex min-w-0 flex-col gap-2 @lg/entry:flex-row @lg/entry:items-center">
        <div className="min-w-0 flex-1 space-y-1 text-hint wrap-anywhere text-muted-foreground">
          <p className="font-mono text-body font-medium text-foreground">{name}</p>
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
