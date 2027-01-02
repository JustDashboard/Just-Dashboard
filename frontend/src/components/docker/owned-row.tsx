import { Explain } from "@/components/explain"
import { rowChosen } from "@/components/row-list"
import { cn } from "@/lib/utils"

/**
 * Container and volume lists open the resource by name and filter by owner.
 * Give each line 24px under a mouse and 44px under a finger. Borrow from
 * the row's padding at either end so the desktop list keeps its density. In a
 * compact list the words stand as close as in a list whose second line is not
 * pressed: `NAME_REACH` and `OWNER_REACH` take the 44px from round them.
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
      <div className="flex h-6 min-w-0 items-center @max-3xs/owned-list:col-span-full @max-3xs/owned-list:row-start-2 @max-3xs/owned-list:h-auto! @max-3xs/owned-list:min-h-11 not-in-data-[compact-inventory]:pointer-coarse:h-11">
        {name}
      </div>
      <div className="@container col-span-full row-start-2 flex h-6 min-w-0 items-center gap-1.5 text-hint text-muted-foreground @max-3xs/owned-list:row-start-3 @max-3xs/owned-list:h-auto! @max-3xs/owned-list:min-h-11 @max-3xs/owned-list:flex-wrap @max-3xs/owned-list:gap-y-0.5 not-in-data-[compact-inventory]:pointer-coarse:h-11">
        {children}
      </div>
    </div>
  )
}

// A short name like "db" still owns a full press. Truncation clips a hit-area
// pseudo-element, so the controls themselves fill the height of their lines.
export const ROW_PRESS = "h-6 min-w-6 pointer-coarse:h-11 pointer-coarse:min-w-11"

/**
 * An owner keeps the width of its word, so what is said after it stands beside
 * it: a finger's 44px lie over a shorter one from its middle.
 */
export const OWNER_PRESS =
  "h-6 min-w-6 pointer-coarse:relative pointer-coarse:h-11 pointer-coarse:after:absolute pointer-coarse:after:inset-y-0 pointer-coarse:after:left-1/2 pointer-coarse:after:w-11 pointer-coarse:after:-translate-x-1/2"

/**
 * In a compact list a finger's 44px on the name reaches up through the row's
 * padding, and on the owner a little either way, so neither covers the other
 * or the readings under them.
 */
export const NAME_REACH =
  "in-data-[compact-inventory]:pointer-coarse:@3xs/owned-list:-mt-5 in-data-[compact-inventory]:pointer-coarse:@3xs/owned-list:pt-5"
export const OWNER_REACH =
  "in-data-[compact-inventory]:pointer-coarse:@3xs/owned-list:-mt-2 in-data-[compact-inventory]:pointer-coarse:@3xs/owned-list:-mb-3 in-data-[compact-inventory]:pointer-coarse:@3xs/owned-list:pt-2 in-data-[compact-inventory]:pointer-coarse:@3xs/owned-list:pb-3"

/** The line between two rows. The last row keeps the room for it and draws none. */
const LINE = "row-line last:after:hidden"

/** A phone's group is rounder than a desk's, and so is the row marked inside it. Beside `ROW_BLEED`. */
export const BLED_CORNER = "phone-screen:group-data-[framed]/panel:rounded-choice"

/** The same lines in a list whose rows take `ROW_BLEED` themselves, and the room a `RowList` keeps in a group. */
export const BLED_LINES = "group-data-[framed]/panel:py-2 *:row-line *:last:after:hidden"

export const ROW = cn("grid min-h-14.25 items-center gap-x-3 py-2", LINE)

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
  "grid min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg px-3 py-3 @max-3xs/owned-list:grid-cols-main-end @max-3xs/owned-list:p-1.5 @max-3xs/owned-list:wrap-anywhere @max-3xs/owned-list:[--row-line-inset:0.375rem]",
  LINE,
)
export const RUN_FACTS = "col-span-full mt-1.5 min-w-0 text-hint"
/** The readings under an owner a finger can press: they start where its 44px end. */
export const OWNED_FACTS = cn(RUN_FACTS, "pointer-coarse:mt-2 pointer-coarse:@3xs/owned-list:mt-3")
export const RUN_NAME =
  "@max-3xs/owned-list:h-auto! @max-3xs/owned-list:min-h-11 @max-3xs/owned-list:whitespace-normal"
export const RUN_MENU_GHOST = "size-8 pointer-coarse:size-10"
export const RUN_USAGE =
  "numeric flex h-4 min-w-0 items-center gap-x-3 overflow-hidden text-muted-foreground [&>span]:whitespace-nowrap @max-3xs/owned-list:h-auto @max-3xs/owned-list:min-h-4 @max-3xs/owned-list:flex-wrap @max-3xs/owned-list:gap-y-0.5 @max-3xs/owned-list:[&>span]:whitespace-normal"

/** A first sample can measure memory before it can measure CPU. */
export function MissingReading({ reason }: { reason?: string }) {
  return (
    <p className="text-right font-id text-body text-faint">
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
