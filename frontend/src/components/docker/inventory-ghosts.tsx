import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { BLEED, OwnedRowIdentity, ROW, RUN_BLEED, RUN_MENU_GHOST, RUN_ROW } from "./owned-row"

type Ghosts = {
  slot: string
  widths: string[]
  mark?: React.ReactNode
  detail: string
  children: React.ReactNode
}

const logo = <Skeleton className="size-8 shrink-0 rounded-lg" />

/** An owner's second line is a separate press, including in a touch table. */
function GhostName({ width, detail, owned }: { width: string; detail: string; owned?: boolean }) {
  const name = <Skeleton className={cn("h-3 max-w-full rounded-sm", width)} />
  const second = <Skeleton className={cn("h-2.5 max-w-full rounded-sm", detail)} />
  return owned ? (
    <OwnedRowIdentity name={name}>{second}</OwnedRowIdentity>
  ) : (
    <span className="min-w-0 flex-1 space-y-1.5">
      {name}
      {second}
    </span>
  )
}

/** The same tracks, inset, mark and actions as a populated inventory row.
 * Each list supplies only the readings between its name and its verbs. */
export function WideInventoryGhosts({
  slot,
  widths,
  columns,
  choosing,
  mark = logo,
  owned,
  detail,
  children,
}: Ghosts & { columns: string; choosing: boolean; owned?: boolean }) {
  return (
    <div role="rowgroup" aria-hidden data-slot={slot}>
      {widths.map((width, index) => (
        <div key={index} className={cn(ROW, BLEED, columns)}>
          {choosing && <span />}
          <div className="flex min-w-0 items-center gap-3">
            {mark}
            <GhostName width={width} detail={detail} owned={owned} />
          </div>
          {children}
          <span />
        </div>
      ))}
    </div>
  )
}

/** Reserve the exact height of the corresponding reading, even on touch. */
export function GhostLine({
  height,
  width,
  end,
}: {
  height: string
  width: string
  end?: boolean
}) {
  return (
    <span className={cn("flex min-w-0 items-center", height, end && "justify-between")}>
      <Skeleton className={cn("h-2.5 max-w-full rounded-sm", width)} />
      {end && <Skeleton className="h-2.5 w-12 max-w-full rounded-sm" />}
    </span>
  )
}

/** A name and its owner, or the list's own two lines (path or image ID).
 * The facts below them keep each inventory's final shape. */
export function NarrowInventoryGhosts({
  slot,
  widths,
  mark = logo,
  detail,
  lines,
  list = RUN_BLEED,
  row = RUN_ROW,
  children,
}: Ghosts & { lines?: [string, string]; list?: string; row?: string }) {
  return (
    <ul aria-hidden data-slot={slot} className={list}>
      {widths.map((width, index) => (
        <li key={index} className={row}>
          {mark}
          {lines ? (
            <>
              <GhostLine height={lines[0]} width={width} />
              <GhostLine height={lines[1]} width={detail} />
            </>
          ) : (
            <GhostName owned width={width} detail={detail} />
          )}
          <span className={RUN_MENU_GHOST} />
          {children}
        </li>
      ))}
    </ul>
  )
}
