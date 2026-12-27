import { cn } from "@/lib/utils"
import { Address, addressTitle } from "@/components/security/marks"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * A list read down its columns, one line to a row, on hairlines: a blocked
 * address, a decision, an alert. They were framed tables whose cells stacked
 * a second line under the first wherever a row had more to say (a country, a
 * category, "held 2 times"), so rows differed in height and the tables ran
 * off a phone's edge.
 *
 * Every row here is one height whatever it holds: `columns` is the grid every
 * row shares where the list has room for it, so a column lines up down the
 * list without a table, and a cell with nothing to say keeps its place.
 * Where it has not (a phone, a half-width column) a row is two fixed lines:
 * `LineCell main` holds the first, and what it passes as `under` is the
 * second, where the columns that have no room (`wide`) say the one thing
 * worth keeping. Which of the two a list draws follows the list's own width,
 * not the window's: the same list is half a row on a laptop and a whole one
 * on a tablet. `roomy` is for a list whose columns need the wider measure.
 */
export function LineList({
  columns,
  label,
  roomy,
  className,
  children,
}: {
  /** The grid's columns where there is room, as a `grid-template-columns` value. */
  columns: string
  label: string
  /** The columns need 56rem rather than 42rem before they are drawn. */
  roomy?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <ul
      data-slot="line-list"
      data-roomy={roomy || undefined}
      aria-label={label}
      style={{ "--line-columns": columns } as React.CSSProperties}
      className={cn(
        "group/lines @container flex min-w-0 animate-rise flex-col divide-y divide-hairline",
        className,
      )}
    >
      {children}
    </ul>
  )
}

export function LineRow({ className, children, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="line-row"
      className={cn(
        "grid h-14 min-w-0 grid-cols-main-end items-center gap-x-4",
        WIDE_ROW,
        className,
      )}
      {...props}
    >
      {children}
    </li>
  )
}

// A list is wide from 42rem of its own width, or from 56rem where it is
// `roomy`. Written out for both, because a class is found by its whole name.
const WIDE_ROW =
  "group-[:not([data-roomy])]/lines:@2xl:h-11 group-[:not([data-roomy])]/lines:@2xl:grid-cols-[var(--line-columns)] group-data-[roomy]/lines:@4xl:h-11 group-data-[roomy]/lines:@4xl:grid-cols-[var(--line-columns)]"
const WIDE_ONLY =
  "hidden group-[:not([data-roomy])]/lines:@2xl:flex group-data-[roomy]/lines:@4xl:flex"
/** Drawn only where the list is narrow: the second line, a figure that has a column when wide. */
export const WIDE_GONE =
  "group-[:not([data-roomy])]/lines:@2xl:hidden group-data-[roomy]/lines:@4xl:hidden"

/**
 * One cell of a row. `main` is the cell a phone keeps, with `under` as its
 * second line there; `wide` is a column drawn only where there is a grid;
 * `end` is the cell at the row's far end, kept at every width.
 */
export function LineCell({
  main,
  wide,
  end,
  under,
  title,
  className,
  children,
}: {
  main?: boolean
  wide?: boolean
  end?: boolean
  /** The row's second line on a phone. Only read with `main`. */
  under?: React.ReactNode
  title?: string
  className?: string
  children?: React.ReactNode
}) {
  if (main)
    return (
      <div className={cn("min-w-0", className)}>
        <div className="flex min-w-0 items-center gap-2 text-body leading-5">{children}</div>
        <div className={cn("truncate text-hint leading-5 text-muted-foreground", WIDE_GONE)}>
          {under ?? "\u00a0"}
        </div>
      </div>
    )
  return (
    <div
      title={title}
      className={cn(
        "min-w-0 items-center gap-2 text-body",
        wide ? WIDE_ONLY : "flex",
        end && "justify-end",
        className,
      )}
    >
      {children}
    </div>
  )
}

// Tighten only the inner gutters on a phone. Keep the address and the
// action button clear of the sheet edges, and the headings over their cells.
export const HOLD_TABLE = cn(
  "@max-3xs/holds:block",
  "@3xs/holds:@max-md/holds:[&_:is(th,td):not(:first-child)]:pl-1",
  "@3xs/holds:@max-md/holds:[&_:is(th,td):not(:last-child)]:pr-1",
)

// At large text sizes the address needs the full row. Keep the holder or
// expiry beside the menu, with the same table headers.
export const HOLD_ROW = cn(
  "@max-3xs/holds:grid @max-3xs/holds:grid-cols-main-end @max-3xs/holds:items-center @max-3xs/holds:gap-1 @max-3xs/holds:p-2",
  "@max-3xs/holds:[&>td]:w-full @max-3xs/holds:[&>td]:max-w-full @max-3xs/holds:[&>td]:p-0 @max-3xs/holds:[&>td]:whitespace-normal @max-3xs/holds:[&>td:first-child]:col-span-full",
  "@max-3xs/holds:[&_.truncate]:wrap-anywhere @max-3xs/holds:[&_.truncate]:whitespace-normal",
)

/** A release acts on the entire address or range. Keep it readable without a hover. */
export function AddressLine({ value }: { value: string }) {
  const [base, bits] = value.split("/")
  const whole = addressTitle(base, value)
  const address = <MonoValue value={base} className="min-w-0 whitespace-normal" />
  return (
    <span className="inline-flex min-w-0 items-center font-medium" title={whole}>
      <Address ip={base} title={whole}>
        {bits ? (
          <span className="min-w-0 font-mono whitespace-normal">
            {address}
            <span className="inline-block">/{bits}</span>
          </span>
        ) : (
          address
        )}
      </Address>
    </span>
  )
}
