"use client"

import Link from "@/components/link"
import { useRouter } from "next/navigation"
import { Bone } from "@/components/bone"
import { ChoiceMark, PickSurface } from "@/components/pick-surface"
import { TILE } from "@/components/tile"
import { BlurFade } from "@/components/ui/blur-fade"
import { BorderBeam } from "@/components/ui/border-beam"
import { Skeleton } from "@/components/ui/skeleton"
import { surfacePress } from "@/lib/choice-press"
import { nameSays } from "@/lib/label-words"
import { holdNavigation } from "@/lib/link-guard"
import { cn } from "@/lib/utils"

/**
 * The press of a choice's surface, and `go` for the control on its title — the
 * keyboard's way in, which takes the same act without the pointer's filters.
 *
 * The surface does not become a second tab stop or a second button: the title
 * is the control and carries the verb in its name (§12), so the surface takes
 * only `onClick`, behind the `jsx-a11y` comment every caller already writes.
 */
export function useChoicePress({
  href,
  onSelect,
  disabled,
}: {
  href?: string
  onSelect?: () => void
  disabled?: boolean
}) {
  const router = useRouter()
  const go = () => {
    if (disabled) return
    if (!href) onSelect?.()
    else if (!holdNavigation(href)) router.push(href)
  }
  const onClick = (event: React.MouseEvent<HTMLElement>) =>
    surfacePress(event, go, { href, disabled })
  return { onClick, go }
}

/**
 * A `ChoiceRow`'s box inside its `PickSurface`: 56px at least, so with the
 * surface's 1px on each side every row of a list is 58px whether it has a
 * second line or not. A phone sets the second line taller, so the padding
 * gives way there. Shared with `ChoiceListSkeleton`, which is the reason it is
 * a constant.
 */
export const CHOICE_ROW_BOX = "flex min-h-14 min-w-0 rounded-inherit px-3 py-2.5 phone-screen:py-2"

/**
 * A row's name. One in mono (a store's, a variable's) is set at its own
 * size's height, as a literal in the description is: at the line's height the
 * other face's taller ascent grew the line a pixel, and the row past the 58px
 * its ghost keeps. One that is cut with an ellipsis clips what hangs below the
 * line, so it keeps room for the tail of a "g".
 */
const CHOICE_ROW_TITLE =
  "text-body font-medium [&_.font-id]:leading-none [&_.font-id.truncate]:leading-tight"

/**
 * One *instance* among many of the same kind: a repository, an image tag, a
 * container already on the host.
 *
 * The shape §12 settled on — the title is a real `<button>` carrying the verb
 * in its accessible name, and the press on the surrounding row is a
 * convenience for the pointer — with the one thing the reading register's row
 * does not have: a ground of its own. A row that is a click target and looks
 * exactly like a row that is a reading makes a chooser read as a listing. The
 * card's ground and its hover say it is a press; it draws no arrow (the
 * standard's *No arrow on a card*).
 */
export function ChoiceRow({
  workspaceItem,
  leading,
  title,
  verb,
  description,
  columns,
  wrapTitle,
  trailing,
  actions,
  onSelect,
  href,
  chosen,
  disabled,
  off,
  busy,
  index,
  children,
  className,
}: {
  workspaceItem?: { id: string; name: string }
  leading?: React.ReactNode
  title: React.ReactNode
  /** The accessible name of the title control — "Import operator/api". */
  verb: string
  description?: React.ReactNode
  /**
   * The title and the description side by side rather than one over the other,
   * for a list read down its columns: every name starts on one edge and every
   * value on another, as long as the row's edge is the same width on each row.
   */
  columns?: boolean
  /**
   * Allow a second line for the name. In a narrow column the name always
   * gets the full width below the mark and actions, even with large type.
   */
  wrapTitle?: boolean
  trailing?: React.ReactNode
  /**
   * A second thing you can do to this row — discard it, rename it — drawn
   * beside the trailing readings rather than floating over them.
   *
   * It is a slot rather than an overlay because the overlay was a defect: an
   * `IconAction` positioned `absolute right-2` against the `<li>` while the
   * row reserved its space with `pr-12` against a box that `ROW_BLEED` had
   * made twelve pixels wider on each side, so the button sat on top of the
   * last reading in the row. Laid out in the flow there is nothing to
   * mis-measure. Use `DimActions` inside it: always drawn, one step of
   * opacity until the pointer is on the row (§6), because a control revealed
   * only on hover does not exist on a touch screen.
   */
  actions?: React.ReactNode
  onSelect?: () => void
  /** Where the row goes, when it navigates rather than choosing in place. */
  href?: string
  /** The one taken, in a list you choose from: the blue edge and the tick at its end. */
  chosen?: boolean
  /**
   * A row that names something with nowhere to go yet — a service compose has
   * not created. It keeps its card and its actions, and loses the pointer and
   * the control. A card that looks pressable and does nothing is the defect
   * `ChoiceCard`'s own `disabled` exists to prevent.
   */
  disabled?: boolean
  /**
   * The thing this row names is switched off (a site that is not served, a
   * paused stream, a rule that tells nobody) and still opens. It steps back in
   * ink, never in opacity, which takes the words under 4.5:1: the name in the
   * second ink, the line under it in the faint one. Only the mark fades.
   */
  off?: boolean
  /**
   * The thing this row names is working right now — a run in flight, a test
   * delivery being sent, a backup being taken — so a light runs around its
   * edge (§11 *live*), and the eye finds it in a list without reading. It is
   * drawn over the edge rather than passed in as a child, because a child
   * would flip the row to its two-line layout.
   */
  busy?: boolean
  /**
   * Position in the list, for the arrival stagger `ChoiceCard` has (§11
   * *arrived*). Leave it out and the row simply appears, which is right for a
   * list that re-renders under a poll.
   */
  index?: number
  /**
   * What the row carries beneath its line at the full width of the card — a
   * container's live readings on a screen too narrow to hold them beside its
   * name. Presses inside it still reach the row, except on a control.
   */
  children?: React.ReactNode
  className?: string
}) {
  const press = useChoicePress({ href, onSelect, disabled })
  const nameClass = cn(
    CHOICE_ROW_TITLE,
    off && "text-muted-foreground",
    "block max-w-full min-w-0",
    wrapTitle
      ? "line-clamp-2 wrap-anywhere @max-3xs/choice:line-clamp-none"
      : "truncate @max-xs/choice:wrap-anywhere @max-xs/choice:whitespace-normal",
  )
  // A role picker or several readings can grow even while the viewport
  // stays put. Reserve a name before packing the trailing group. If the
  // group needs its own line the name takes the rest of the first line.
  const lineClass =
    "flex-wrap items-center gap-x-3 gap-y-1 @max-3xs/choice:grid @max-3xs/choice:grid-cols-main-end"
  // On a 320px phone that reserve is a third of a name. There the mark and
  // the name are one item as wide as the name's own words, so a status that
  // would cut them takes the line below, and a row whose name fits keeps one.
  // The description asks for no width of its own: it is cut as it always was.
  const whole = !wrapTitle
  const line = (
    <>
      <span
        className={cn(
          "contents",
          whole &&
            "@3xs/choice:@max-xs/choice:flex @3xs/choice:@max-xs/choice:min-w-0 @3xs/choice:@max-xs/choice:flex-auto @3xs/choice:@max-xs/choice:items-center @3xs/choice:@max-xs/choice:gap-x-3",
        )}
      >
        {leading && (
          <span className={cn("flex shrink-0 items-center", off && "opacity-80")}>{leading}</span>
        )}
        <span
          className={cn(
            "min-w-0 flex-1 @max-3xs/choice:order-last @max-3xs/choice:col-span-full @3xs/choice:min-w-16 @sm/choice:min-w-24 @lg/choice:min-w-32",
            columns &&
              "grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)] items-center gap-3 @max-3xs/choice:block @lg/choice:min-w-56",
          )}
        >
          {disabled ? (
            <span className={nameClass}>{title}</span>
          ) : (
            // The press is laid over the title rather than wrapped round it: a
            // title holds more than its name (a `Tag`, a kind, a port), and a
            // press named by its verb ("Open ens3") round "ens3 bridge" held
            // words its name did not, so a voice user who says what they see
            // could not press it (WCAG 2.5.3, axe `label-content-name-mismatch`).
            // The title stays readable unless the verb says every word of it.
            <span className="relative block max-w-full min-w-0 @max-3xs/choice:grid @max-3xs/choice:grid-cols-1 @max-3xs/choice:items-center @max-3xs/choice:pointer-coarse:min-h-[44px]">
              <span aria-hidden={nameSays(verb, title) || undefined} className={nameClass}>
                {title}
              </span>
              {href ? (
                <Link
                  data-workspace-item={workspaceItem?.id}
                  data-workspace-name={workspaceItem?.name}
                  data-slot="choice-press"
                  href={href}
                  aria-label={verb}
                  onClick={(event) => event.stopPropagation()}
                  className="absolute inset-0"
                />
              ) : (
                <button
                  data-workspace-item={workspaceItem?.id}
                  data-workspace-name={workspaceItem?.name}
                  data-slot="choice-press"
                  type="button"
                  aria-label={verb}
                  // The row's own handler already fires on the pointer; this one
                  // is for the keyboard and must not run the action twice.
                  onClick={(event) => {
                    event.stopPropagation()
                    press.go()
                  }}
                  className="absolute inset-0"
                />
              )}
            </span>
          )}
          {description && (
            // A literal in mono inside the line (an address, a URL) is set
            // at its own size's height: the other face's taller ascent grew
            // the line a pixel, and the row past the 58px every card and its
            // ghost keep. An inline box the line opens with (a key beside a
            // face) is held to the line's top for the same reason: at the
            // baseline, the shorter mono inside it lifted it 1.5px.
            <span
              className={cn(
                "block truncate text-hint @max-3xs/choice:wrap-anywhere @max-3xs/choice:whitespace-normal [&_.font-id]:leading-none [&_.font-id.truncate]:leading-tight [&>.inline-flex]:align-top",
                off ? "text-faint" : "text-muted-foreground",
                whole && "@3xs/choice:@max-xs/choice:contain-inline-size",
              )}
            >
              {description}
            </span>
          )}
        </span>
      </span>
      <span className="ml-auto flex max-w-full min-w-0 shrink-0 flex-wrap items-center justify-end gap-2 empty:hidden @max-3xs/choice:flex-col-reverse @max-3xs/choice:items-end @max-3xs/choice:gap-1">
        {trailing}
        {chosen && <ChoiceMark />}
        {actions && (
          // The row around these is a click target, so a press that lands
          // on one of them must not also fire it: discarding a draft
          // navigated to the draft it had just deleted.
          <span
            role="presentation"
            onClick={(event) => event.stopPropagation()}
            className="flex max-w-full shrink-0 flex-wrap items-center justify-end"
          >
            {actions}
          </span>
        )}
      </span>
    </>
  )
  const body = (
    <>
      {busy && (
        <span aria-hidden className="pointer-events-none absolute -inset-px rounded-inherit">
          <BorderBeam size={80} duration={4} />
        </span>
      )}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the pointer's larger target: the row's name is the link or button a keyboard opens it by */}
      <div
        // A control of its own inside the row — a copy button in the second
        // line, a switch beneath it — is not a press on the row.
        onClick={press.onClick}
        className={cn(
          // A fixed minimum, because a description is optional and a run of
          // cards where some are a line taller than others reads as a list
          // that failed to load rather than as a list of different things.
          // A row without one centres its title in the same box; nothing
          // reserves an empty second line, which would be a row claiming
          // content it has not got.
          // The unnamed group as well, so `DimActions` in the actions slot
          // brightens with the row the way it does in a table.
          "group group/choice text-left",
          CHOICE_ROW_BOX,
          "@max-3xs/choice:px-1.5",
          !disabled && "cursor-pointer",
          children ? "flex-col gap-2.5" : lineClass,
          className,
        )}
      >
        {/* Keep the launcher's DOM node through a rotation. A dialog may
            still need to give focus back to it after the readings move. */}
        <div className={children ? cn("flex min-w-0", lineClass) : "contents"}>{line}</div>
        {children}
      </div>
    </>
  )
  const card = (
    <PickSurface chosen={chosen} inert={disabled}>
      {body}
    </PickSurface>
  )
  return (
    <li data-slot="choice-row" className="@container/choice min-w-0">
      {/* Capped, so the rows past the first screen arrive together rather
          than a list of forty taking over a second to finish landing. */}
      {index === undefined ? card : <BlurFade delay={Math.min(index, 11) * 0.03}>{card}</BlurFade>}
    </li>
  )
}

/**
 * What the next run of cards is, and how many of them.
 *
 * A label rather than a panel header: these are parts of one list, not blocks
 * of their own, and a second title under the page's would rank them as
 * sections they are not. The Docker lists split
 * by what needs you first; the Git page shelves its checkouts by the account
 * their remote belongs to, with the account drawn as itself in `leading`.
 */
export function GroupRule({
  label,
  count,
  leading,
  detail,
}: {
  label: string
  count?: number
  /** The group drawn as itself, before its name: the account a shelf of checkouts belongs to. */
  leading?: React.ReactNode
  /** Where the group is, after the count — a host that is no product's. */
  detail?: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {leading && <span className="flex shrink-0 items-center">{leading}</span>}
      <p className="eyebrow min-w-0 truncate">{label}</p>
      {/* Left out where the label ends in a figure of its own — a date — and
          the count would read as part of it. */}
      {count !== undefined && (
        <span className="numeric shrink-0 text-micro text-muted-foreground">{count}</span>
      )}
      {detail && (
        <span className="min-w-0 truncate font-id text-micro text-muted-foreground">{detail}</span>
      )}
    </div>
  )
}

/** A run of `ChoiceRow`s. Gapped rather than hairlined: each row owns its ground. */
export function ChoiceList({ className, ...props }: React.ComponentProps<"ul">) {
  return <ul data-slot="choice-list" className={cn("min-w-0 space-y-2", className)} {...props} />
}

const GHOST_WIDTHS = ["w-32", "w-40", "w-28", "w-36"]

/**
 * Cards where a `ChoiceList` will be, each at its `ChoiceRow`'s own box, so the
 * list holds still when it lands (D11).
 *
 * Every page had imitated one: `LoadingRows` forced into a card's shape with a
 * class hack, grey slabs at 56, 58 and 62px, a mark and two lines in one place
 * and none in the next. This is drawn from the same box constant the row is,
 * with the mark slot at the size the row's leading mark takes (`sm` a
 * `ProductLogo size="sm"` or a `KindTile`, `md` a 40px tile, which makes the
 * real row 62px and so the ghost too), a bar where the name goes, a second
 * one under it when the rows carry a description, and a trailing bar where
 * the readings stand, which a phone does not draw. Every piece keeps
 * `data-slot="skeleton"`, the mark a spec waits on. No rows draws nothing:
 * the empty slab is the caller's to say.
 *
 * `band` is for rows that carry `children` on a phone only (the readings a
 * narrow screen moves under the name): below `sm` each ghost holds that many
 * lines of hint under its line, as the row does, so the list is as tall
 * waiting as landed. Pass `lines={2}` too when the rows have a description:
 * a row with one is a pixel taller than the 56px box.
 */
export function ChoiceListSkeleton({
  rows,
  mark = "sm",
  lines = 1,
  aside = true,
  band,
  className,
}: {
  rows: number
  mark?: "sm" | "md" | false
  lines?: 1 | 2
  aside?: boolean
  /** Lines of hint the rows carry under their line on a phone (`children` below `sm`). */
  band?: 1 | 2
  className?: string
}) {
  if (rows <= 0) return null
  return (
    <ul aria-hidden data-slot="choice-list-skeleton" className={cn("min-w-0 space-y-2", className)}>
      {Array.from({ length: rows }, (_, index) => {
        const line = (
          <>
            {mark && <Skeleton className={cn("shrink-0", TILE[mark])} />}
            <span className="min-w-0 flex-1">
              <span className="block text-body">
                <Bone className={GHOST_WIDTHS[index % GHOST_WIDTHS.length]} />
              </span>
              {lines === 2 && (
                <span className="block text-hint">
                  <Bone className="w-48" />
                </span>
              )}
            </span>
            {aside && (
              <span className="shrink-0 text-body max-sm:hidden">
                <Bone className="w-24" />
              </span>
            )}
          </>
        )
        return (
          <li key={index}>
            <PickSurface inert>
              {band ? (
                // The row's own two layouts: its line with the band under it
                // on a phone, as `children` draws it, and the line alone above.
                <div
                  className={cn(
                    CHOICE_ROW_BOX,
                    "items-center gap-3 max-sm:flex-col max-sm:gap-2.5",
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3 max-sm:self-stretch">
                    {line}
                  </div>
                  <div className="flex min-w-0 flex-col gap-y-2 self-stretch sm:hidden">
                    {Array.from({ length: band }, (_, at) => (
                      <span key={at} className="block text-hint">
                        <Bone className={at === 0 ? "w-28" : "w-40"} />
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <div className={cn(CHOICE_ROW_BOX, "items-center gap-3")}>{line}</div>
              )}
            </PickSurface>
          </li>
        )
      })}
    </ul>
  )
}
