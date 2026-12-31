import { Explain } from "@/components/explain"
import { rowChosen } from "@/components/row-list"
import { cn } from "@/lib/utils"

/**
 * Container and volume lists open the resource by name and filter by owner.
 * Give each line 24px under a mouse and 44px under a finger. Borrow from
 * the row's padding at either end so the desktop list keeps its density.
 * In a compact list the name and owner join the row grid. Lists with an owned-list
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
    <div className="-my-1 flex min-w-0 flex-1 flex-col in-data-[compact-inventory]:contents pointer-coarse:-my-2">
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

/**
 * The hairline under a row and under the column names. An image, so it starts
 * and stops at the row's text and the corner of the row's fill does not bend it.
 */
export const ROW_LINE =
  "border-b border-hairline [border-image:linear-gradient(to_right,transparent_0.75rem,var(--hairline)_0.75rem,var(--hairline)_calc(100%_-_0.75rem),transparent_calc(100%_-_0.75rem))_1]"

/** The same hairline between the rows of a list whose rows take `ROW_BLEED` themselves. */
export const BLED_LINES =
  "divide-y divide-hairline *:[border-image:linear-gradient(to_right,transparent_0.75rem,var(--hairline)_0.75rem,var(--hairline)_calc(100%_-_0.75rem),transparent_calc(100%_-_0.75rem))_1]"

export const ROW = cn("grid min-h-14.25 items-center gap-x-3 py-2", ROW_LINE)

// The wash reaches one step into the page gutter. On a narrow screen the
// whole run steps out, so each row does.
export const BLEED = "-mx-3 rounded-lg px-3"
export const RUN_BLEED = "-mx-3 @max-3xs/owned-list:-mx-1.5"

/** Hover is a wash, chosen a fill. The wash stays while the row's menu is open, so the row it acts on is still marked. */
export const rowGround = (chosen: boolean) =>
  chosen ? rowChosen : "hover:bg-row-hover has-aria-expanded:bg-row-hover"

// In a narrow inventory the mark, name and menu share the first line.
// The identity wrappers use display: contents so the owner, path or ID
// can occupy the entire second line. At large type the name moves below
// the mark and menu so rows sharing a prefix remain distinct. The ghost
// reserves the menu's height on that line too.
export const RUN_ROW = cn(
  "grid min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg px-3 py-3 @max-3xs/owned-list:grid-cols-main-end @max-3xs/owned-list:p-1.5 @max-3xs/owned-list:wrap-anywhere",
  ROW_LINE,
)
export const RUN_FACTS = "col-span-full mt-1.5 min-w-0 text-hint"
export const RUN_NAME =
  "@max-3xs/owned-list:h-auto! @max-3xs/owned-list:min-h-11 @max-3xs/owned-list:whitespace-normal"
export const RUN_MENU_GHOST = "size-8 pointer-coarse:size-10"
export const RUN_USAGE =
  "numeric flex h-4 min-w-0 items-center gap-x-3 overflow-hidden text-muted-foreground [&>span]:whitespace-nowrap @max-3xs/owned-list:h-auto @max-3xs/owned-list:min-h-4 @max-3xs/owned-list:flex-wrap @max-3xs/owned-list:gap-y-0.5 @max-3xs/owned-list:[&>span]:whitespace-normal"

/** A first sample can measure memory before it can measure CPU. */
export function MissingReading({ reason }: { reason?: string }) {
  return (
    <p className="text-right font-id text-faint">
      {reason ? (
        <Explain face="term" tip={reason} className="min-w-6 text-right pointer-coarse:min-w-11">
          <span aria-hidden>—</span>
          <span className="sr-only">{reason}</span>
        </Explain>
      ) : (
        <span role="img" aria-label="Unavailable">
          —
        </span>
      )}
    </p>
  )
}
