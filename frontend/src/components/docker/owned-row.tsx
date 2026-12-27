/**
 * Container and volume lists open the resource by name and filter by owner.
 * Give each line 24px under a mouse and 44px under a finger. Borrow from
 * the row's padding at either end so the desktop list keeps its density.
 * Below xl the name and owner join the row grid. Lists with an owned-list
 * container give each its own line when enlarged text leaves too little
 * space between the mark and the menu.
 */
export function OwnedRowIdentity({
  name,
  children,
}: {
  name: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="-my-1 flex min-w-0 flex-1 flex-col max-xl:contents pointer-coarse:-my-2">
      <div className="flex h-6 min-w-0 items-center @max-3xs/owned-list:col-span-full @max-3xs/owned-list:row-start-2 @max-3xs/owned-list:h-auto! @max-3xs/owned-list:min-h-11 pointer-coarse:h-11">
        {name}
      </div>
      <div className="@container col-span-full row-start-2 flex h-6 min-w-0 items-center gap-1.5 text-hint text-muted-foreground @max-3xs/owned-list:row-start-3 @max-3xs/owned-list:h-auto! @max-3xs/owned-list:min-h-11 @max-3xs/owned-list:flex-wrap @max-3xs/owned-list:gap-y-0.5 pointer-coarse:h-11">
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

// In a narrow inventory the mark, name and menu share the first line.
// The identity wrappers use display: contents so the owner, path or ID
// can occupy the entire second line. Ghosts use the very same grid.
export const RUN_ROW =
  "grid min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-md border-b border-hairline px-3 py-3"
export const RUN_FACTS = "col-span-full mt-1.5 min-w-0 text-hint"
