/**
 * Container and volume lists open the resource by name and filter by owner.
 * Give each line 24px under a mouse and 44px under a finger. Borrow from
 * the row's padding at either end so the desktop list keeps its density.
 * Ghosts take the same two lines.
 */
export function OwnedRowIdentity({
  name,
  children,
}: {
  name: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="@container -my-1 flex min-w-0 flex-1 flex-col pointer-coarse:-my-2">
      <div className="flex h-6 min-w-0 items-center pointer-coarse:h-11">{name}</div>
      <div className="flex h-6 min-w-0 items-center gap-1.5 text-hint text-muted-foreground pointer-coarse:h-11">
        {children}
      </div>
    </div>
  )
}

// A short name like "db" still owns a full press. Truncation clips a hit-area
// pseudo-element, so the controls themselves fill the height of their lines.
export const ROW_PRESS = "h-6 min-w-6 pointer-coarse:h-11 pointer-coarse:min-w-11"

export const ROW = "grid min-h-14.25 items-center gap-x-3 border-b border-hairline py-2"

// The wash reaches one step into the page gutter. On a narrow screen the
// whole run steps out, so the top and bottom hairlines meet the same edge.
export const BLEED = "-mx-3 rounded-md px-3"
export const RUN_BLEED = "-mx-3 border-t border-hairline"
export const RUN_ROW = "rounded-md border-b border-hairline px-3"
