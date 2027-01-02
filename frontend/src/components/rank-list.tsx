"use client"

import Link from "@/components/link"
import { sharePercent } from "@/lib/format"
import { nameSays } from "@/lib/label-words"
import { cn } from "@/lib/utils"
import { rowChosen } from "@/components/row-list"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * A ranked list that is read rather than measured: a name, a figure and the
 * name's share of the whole, in columns that line up down the list and end on
 * the right-hand edge of the block's head.
 *
 * Insights drew each of these as a `BarList`, and a page of bars of different
 * lengths is a page of white slabs with the figures floating beside them: the
 * row ended wherever its bar did and the figure sat on another line. The share
 * says what the bar's length said, on the line the name is on. A proportion
 * that wants a picture is a `SplitBar` over the list: one strip, the block's
 * full width, that does not grow from row to row.
 *
 * The rows bleed 8px either side so a row's hover wash has room around its
 * text while the text itself stays on the head's left and right edges.
 * On touch the name already fills its row, so give the row a full press.
 * Look for the actual control: a trailing menu needs the room too, a badge
 * in the very same slot does not. Where the figures would squeeze out the
 * name, the press keeps a whole line and the figures follow it.
 */
export type RankItem = {
  key: string
  label: React.ReactNode
  /** What the name is, drawn before it. */
  mark?: React.ReactNode
  /** The row's colour in the `SplitBar` above the list, as a legend. */
  swatch?: string
  /** A literal — a path, an address — set in mono. Default true. */
  mono?: boolean
  value: React.ReactNode
  /** 0–1 of the whole, drawn as a percentage in the last column. */
  share?: number
  /** A reading beside the name. Use wrapHint when it must stay readable. */
  hint?: React.ReactNode
  /** What a press does, as its accessible name: it starts with or holds the row's name. */
  title?: string
  /**
   * What `label` says, where a component draws it (`<PatternText>`,
   * `<RequestPath>`): its words are not known until it runs, so without this
   * they stay readable after a press whose title says them, and are heard
   * twice. Give it only where the component draws exactly these words.
   */
  shows?: string
  /**
   * The press's tip where it is not the title: a row whose words carry a tip
   * of their own (a command line, a full pattern) is pressed through a box
   * laid over them, which takes the pointer from them and their tip with it.
   * It is shown on the pointer only, never read as the press's description.
   */
  tip?: string
  onClick?: () => void
  /**
   * The row's press is on: it says so as a toggle (`aria-pressed`) and its
   * row keeps the accent wash, as `SplitBar`'s picked legend entry does.
   * Only for a row whose press is a button, never one with `href`.
   */
  pressed?: boolean
  /** The page the name opens, for a row that is a way to one rather than a filter. */
  href?: string
  /** A stable key for Workspace to restore focus to this row's link or button. */
  workspaceItem?: string
  /** A verb for the row, drawn before the figures so they stay the last columns. */
  trailing?: React.ReactNode
}

export function RankList({
  items,
  className,
  emptyLabel = "Nothing yet",
  wrapHint = false,
}: {
  items: RankItem[]
  className?: string
  emptyLabel?: React.ReactNode
  /** Give an essential hint a line below the name and let it wrap. */
  wrapHint?: boolean
}) {
  if (items.length === 0) {
    return <p className={cn("py-3 text-hint text-muted-foreground", className)}>{emptyLabel}</p>
  }
  const marked = items.some((item) => item.mark !== undefined)
  const shared = items.some((item) => item.share !== undefined)
  return (
    <ul
      className={cn("@container/ranks -mx-2 flex min-w-0 flex-col", className)}
      data-slot="rank-list"
    >
      {items.map((item) => {
        const pressable = Boolean(item.href ?? item.onClick)
        // A row named by its `title` ("Open caddy, process 3301") lays its
        // link or button over its words rather than around them: around the
        // name and the hint it held words its name did not, and a voice user
        // who says what they see could not press it (WCAG 2.5.3, axe
        // `label-content-name-mismatch`). Without a title the words are the
        // name, and the press is wrapped around them as before.
        const overlaid = pressable && Boolean(item.title)
        const Name: React.ElementType =
          item.href && !overlaid ? Link : item.onClick && !overlaid ? "button" : "div"
        return (
          <li
            key={item.key}
            data-slot="rank-row"
            className={cn(
              "flex min-w-0 items-center gap-3 rounded-sm px-2 transition-colors has-[>a:hover]:bg-row-hover has-[>button:hover]:bg-row-hover has-[>div>[data-slot=rank-press]:hover]:bg-row-hover",
              !wrapHint && "h-8 pointer-coarse:has-[:is(a,button)]:h-11",
              "@max-3xs/ranks:h-auto! @max-3xs/ranks:flex-wrap @max-3xs/ranks:justify-end @max-3xs/ranks:gap-x-1.5 @max-3xs/ranks:gap-y-0",
              item.pressed && [rowChosen, "rounded-sm"],
            )}
          >
            <Name
              data-workspace-item={pressable && !overlaid ? item.workspaceItem : undefined}
              href={overlaid ? undefined : item.href}
              type={pressable && !item.href && !overlaid ? "button" : undefined}
              aria-pressed={
                item.onClick && !item.href && !overlaid && item.pressed !== undefined
                  ? item.pressed
                  : undefined
              }
              onClick={overlaid ? undefined : item.onClick}
              // A tip that says more than the press's name stands on the box
              // round the press, not on the press: on the press it differs from
              // the name and is read as its description, the name and the
              // hint a second time. The press has no title of its own then, so
              // the pointer over it shows the box's.
              title={overlaid ? item.tip : item.title}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 text-left @max-3xs/ranks:basis-full",
                wrapHint ? "min-h-11 py-1.5" : "h-full @max-3xs/ranks:h-6",
                pressable && "@max-3xs/ranks:pointer-coarse:min-h-[44px]",
                overlaid ? "relative" : pressable && "focus-ring-inset",
              )}
            >
              {item.swatch && (
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.swatch }}
                />
              )}
              {marked && (
                <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
                  {item.mark}
                </span>
              )}
              {/* By default the name keeps its width and the hint gives way first, all of
                  it, before the name loses a character: a shared shrink cut an
                  address to "198.51.100…" for two pixels of caption on a phone.
                  A hint with too little room wraps onto a line the row does not
                  show, rather than standing as a one-letter stub. */}
              <span
                className={cn(
                  "flex min-w-0 flex-1",
                  wrapHint ? "flex-col" : "h-4 flex-wrap items-baseline gap-x-2 overflow-hidden",
                )}
              >
                {/* A titled row's press says its name, so the name beside it
                    is hidden rather than read a second time after it, where
                    the title says every word of it. The hint is read after
                    the press: no title says it, and hidden it was lost. */}
                <span
                  aria-hidden={
                    (overlaid && nameSays(item.title, item.shows ?? item.label)) || undefined
                  }
                  className={cn(
                    "max-w-full min-w-0 shrink-0 truncate text-xs leading-4",
                    item.mono === false ? "font-medium" : "font-id",
                  )}
                >
                  {item.label}
                </span>
                {item.hint && (
                  <span
                    className={cn(
                      "pr-px text-micro leading-4 text-muted-foreground",
                      wrapHint
                        ? "wrap-anywhere whitespace-normal"
                        : "min-w-[6ch] flex-[1_1_6ch] truncate",
                    )}
                  >
                    {item.hint}
                  </span>
                )}
              </span>
              {overlaid &&
                (item.href ? (
                  <Link
                    data-slot="rank-press"
                    data-workspace-item={item.workspaceItem}
                    href={item.href}
                    onClick={item.onClick}
                    title={item.tip === undefined ? item.title : undefined}
                    aria-label={item.title}
                    className="absolute inset-0 focus-ring-inset"
                  />
                ) : (
                  <button
                    data-slot="rank-press"
                    data-workspace-item={item.workspaceItem}
                    type="button"
                    aria-pressed={item.pressed}
                    onClick={item.onClick}
                    title={item.tip === undefined ? item.title : undefined}
                    aria-label={item.title}
                    className="absolute inset-0 focus-ring-inset"
                  />
                ))}
            </Name>
            {item.trailing && (
              <span className="flex shrink-0 items-center @max-3xs/ranks:mr-auto @max-3xs/ranks:max-w-full">
                {item.trailing}
              </span>
            )}
            <span
              data-slot="rank-value"
              className="numeric min-w-12 shrink-0 text-right text-xs font-medium text-foreground @max-3xs/ranks:min-h-5 @max-3xs/ranks:max-w-full @max-3xs/ranks:min-w-0 @max-3xs/ranks:wrap-anywhere"
            >
              {item.value}
            </span>
            {shared && (
              <span
                data-slot="rank-share"
                className="numeric w-10 shrink-0 text-right text-hint text-muted-foreground"
              >
                {item.share === undefined ? "" : sharePercent(item.share)}
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * A `RankList` that has not arrived: a name and a figure on rows of the list's
 * own height, so nothing moves when the figures land. It is not bled as the
 * list is: its rows have no wash, and the names already start on the edge.
 */
export function RankSkeleton({
  rows = 5,
  className,
  pressable = true,
  wrapHint = false,
}: {
  rows?: number
  className?: string
  /** Reserve room for the coming controls. Set false for a list of readings only. */
  pressable?: boolean
  /** Reserve the same second line as RankList's wrapHint. */
  wrapHint?: boolean
}) {
  return (
    <div
      className={cn("@container/ranks -mx-2 flex flex-col", className)}
      aria-hidden
      data-slot="rank-skeleton"
    >
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className={cn(
            "flex items-center justify-between gap-3 px-2",
            wrapHint ? "h-11 @max-3xs/ranks:h-16" : "h-8 @max-3xs/ranks:h-11",
            !wrapHint &&
              pressable &&
              "pointer-coarse:h-11 @max-3xs/ranks:pointer-coarse:h-[calc(max(44px,1.5rem)+1.25rem)]",
          )}
        >
          <div className="space-y-1" style={{ width: `${62 - ((index * 17) % 34)}%` }}>
            <Skeleton className="h-3" />
            {wrapHint && <Skeleton className="h-3 w-3/4" />}
          </div>
          <Skeleton className="h-3 w-12 shrink-0" />
        </div>
      ))}
    </div>
  )
}

export type SplitPart = {
  key: string
  count: number
  color: string
  /** The part's name in the legend under the bar. */
  label?: React.ReactNode
  /** What the part weighs as the reader sees it: "1.2 MB", "2,053". */
  figure?: React.ReactNode
  /** Quieter words after the figure: its share, "about 400 keys". */
  note?: React.ReactNode
  /** Drawn before the name in place of the dot in the part's colour: a kind's own mark. */
  mark?: React.ReactNode
  /** What pressing the part's legend entry does, said after the words it shows: "show only hash keys". */
  pickLabel?: string
}

/**
 * Each part's width along the bar, in percent, in the order given; a part
 * with nothing in it is left out. `total` scales the parts against a larger
 * whole (the busiest interface), so the track shows past them; by default
 * they fill it. A part above zero is never narrower than `minShare` of the
 * bar, so the one key type of a hundred or a trickle against the busiest
 * still shows, and the floors are taken back out of the others rather than
 * pushing the last part off the end.
 */
export function splitWidths(
  parts: Pick<SplitPart, "key" | "count">[],
  { total, minShare = 0.01 }: { total?: number; minShare?: number } = {},
): { key: string; width: number }[] {
  const held = parts.filter((part) => part.count > 0)
  const sum = held.reduce((n, part) => n + part.count, 0)
  const scale = Math.max(sum, total ?? 0)
  if (scale <= 0) return []
  const floored = held.map((part) => Math.max(part.count / scale, minShare))
  const over = floored.reduce((n, share) => n + share, 0)
  const fit = over > 1 ? 1 / over : 1
  return held.map((part, index) => ({ key: part.key, width: floored[index] * fit * 100 }))
}

/**
 * One whole as one strip, its parts side by side in their colours. It stays
 * the block's width whatever the figures are, so nothing on the page grows
 * when the window changes: only the join between the parts moves.
 *
 * It is every bar of coloured parts in the product: what a table's bytes are
 * made of, a database's keys by type, traffic by country, in and out against
 * the busiest interface (`total`). Four of them were drawn by hand beside this
 * one, with three gaps between the parts and three legends under them; there
 * is one gap now, two pixels, and one legend.
 *
 * `legend="static"` names the parts under the bar: a dot in the part's colour
 * (or its own `mark`), its name, its figure and a quieter note. `"pick"` makes
 * each entry a button that narrows the page to that part (`onPick`), pressed
 * while it is the one `picked`; pressing it again is the caller's to clear.
 * Without a legend the bar is the reading's picture and a `RankList` or the
 * sentence beside it names the parts.
 */
export function SplitBar({
  parts,
  label,
  legend = "none",
  picked,
  onPick,
  total,
  minShare,
  size = "md",
  gap = true,
  className,
}: {
  parts: SplitPart[]
  /** The bar as a screen reader hears it: what it divides and how. */
  label: string
  legend?: "none" | "static" | "pick"
  /** The part the page is narrowed to, under `legend="pick"`. */
  picked?: string
  onPick?: (key: string) => void
  /** Scale the parts against this rather than their sum. */
  total?: number
  /** The narrowest a part above zero is drawn, 0–1 of the bar. 1% by default. */
  minShare?: number
  /** `sm` is 4px, for a bar in a table cell; `md` 8px. */
  size?: "sm" | "md"
  /** The two-pixel join between parts; off for a bar too small to show it. */
  gap?: boolean
  className?: string
}) {
  const widths = splitWidths(parts, { total, minShare })
  const color = new Map(parts.map((part) => [part.key, part.color]))
  const filled = widths.reduce((n, part) => n + part.width, 0)
  const bar = (
    <span
      role="img"
      aria-label={label}
      data-slot="split-bar"
      className={cn(
        "flex w-full overflow-hidden rounded-full",
        size === "sm" ? "h-1" : "h-2",
        gap && "gap-0.5",
        legend === "none" && className,
      )}
    >
      {widths.map((part) => (
        <span
          key={part.key}
          className="h-full transition-[width] duration-500 ease-out"
          style={{ width: `${part.width}%`, backgroundColor: color.get(part.key) }}
        />
      ))}
      {/* The track shows only where no part is: an empty whole, or the rest
          of a larger one. Between the parts the gap is the page's ground. */}
      {filled < 99.95 && <span className="h-full flex-1 bg-meter-track" />}
    </span>
  )
  if (legend === "none") return bar
  const named = parts.filter((part) => part.count > 0)
  return (
    <div data-slot="split" className={cn("min-w-0 space-y-2", className)}>
      {bar}
      <ul data-slot="split-legend" className="flex flex-wrap gap-x-4 gap-y-1">
        {named.map((part) => {
          const words = (
            <>
              {part.mark ?? (
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: part.color }}
                />
              )}
              {part.label !== undefined && (
                <span className="truncate text-muted-foreground">{part.label}</span>
              )}{" "}
              {part.figure !== undefined && (
                <span className="numeric font-medium text-foreground">{part.figure}</span>
              )}{" "}
              {part.note !== undefined && (
                <span className="numeric text-muted-foreground">{part.note}</span>
              )}
            </>
          )
          const pressed = picked === part.key
          return (
            <li key={part.key} className="flex min-w-0 text-hint">
              {legend === "pick" && onPick ? (
                <button
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => onPick(part.key)}
                  className={cn(
                    "-mx-1 flex min-w-0 items-center gap-1.5 rounded-sm px-1 py-0.5 focus-ring transition-colors hover:bg-row-hover",
                    pressed && [rowChosen, "rounded-sm"],
                  )}
                >
                  {words}
                  {part.pickLabel && <span className="sr-only">, {part.pickLabel}</span>}
                </button>
              ) : (
                <span className="flex min-w-0 items-center gap-1.5">{words}</span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
