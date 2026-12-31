"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { LoadingRows } from "@/components/loading"
import { Fact, FactLine } from "@/components/fact-line"
import { Markdown } from "@/components/markdown"
import { useNow } from "@/hooks/use-now"
import { ago, timestamp } from "@/lib/format"
import { Pane, PaneHeader } from "@/components/panel"
import { PaneBack, paneShown } from "@/components/phone-panes"
import { ResizeHandle } from "@/components/resize-handle"
import { rowChosen } from "@/components/row-list"
import { EmptyNote, ErrorState } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"
import { LabelTag, ShowMore, useOpenParam } from "@/components/github/repo/shared"
import { useSideColumn } from "@/components/github/repo/side-column"
import type { GitHubLabel } from "@/lib/github-types"
import { cn } from "@/lib/utils"

/**
 * Pull requests and Issues as a mail client draws its mail: the list down
 * the left, the one picked read beside it, so reading one never loses the
 * list (they used to replace the list with the thing opened, and a small
 * back button was the only way to the next).
 *
 * The list keeps the width the reader dragged it to, per view. Its head
 * lines up with the detail's head so their dividing lines meet.
 *
 * Below the split width the list takes the full pane. Pressing a row
 * opens the thing as a page of its own with a back arrow in its head.
 */

// The least is where the Issues head (three states, the label select, New)
// still fits without cutting a word.
const SIDE = { base: 384, min: 336, max: 560 }

/** What the one read is never squeezed below by a list dragged wide (`listSideMost`). */
const DETAIL_MIN = 360

/** One head strip's height, so the list's and the detail's meet as one rule. */
export const LIST_HEAD = "min-h-11 gap-2 px-3 @split/tool:h-11"

/**
 * Which one is open: `?pull=<n>` or `?issue=<n>` in the address, pushed so
 * Back steps back through what was read. On a desk with nothing in the
 * address the first row is read beside the list, without writing it there,
 * so the pane is never an empty half of the screen; a phone shows the list.
 */
export function useListPick(param: "pull" | "issue") {
  const [value, setValue] = useOpenParam(param)
  const router = useRouter()
  const pathname = usePathname()
  const asked = value && /^\d+$/.test(value) ? Number(value) : null
  // The one an act was taken on while it was read as the first row, until
  // the address `keep` wrote says so (see `keep`).
  const [held, setHeld] = useState<number | null>(null)
  if (asked !== null && held !== null) setHeld(null)
  const number = asked ?? held
  const column = useSideColumn(`github.repo.${param}s.list`, SIDE, DETAIL_MIN)
  // Whether the step under this one in the history is the list itself: then
  // the back arrow is the browser's Back. A row pressed beside another one
  // read (on a desk, before the window narrowed to one pane) has that other
  // one under it, and an address someone landed on has nothing; the arrow
  // then goes to the list by the address, rather than to another request.
  const pushed = useRef(false)
  const open = useCallback(
    (n: number) => {
      pushed.current = !new URLSearchParams(window.location.search).has(param)
      setValue(String(n))
    },
    [param, setValue],
  )
  const back = useCallback(() => {
    if (pushed.current) {
      pushed.current = false
      window.history.back()
    } else setValue(null)
  }, [setValue])
  // An act on the first row, read without its number in the address, writes
  // the number there (replaced, not pushed): the list read again after the
  // act may no longer start with it (a merged request leaves Open), and the
  // pane must not move to the next one under the reader's hand, where the
  // same press would act on another.
  const keep = useCallback(
    (n: number) => {
      const params = new URLSearchParams(window.location.search)
      if (params.has(param)) return
      setHeld(n)
      params.set(param, String(n))
      router.replace(`${pathname}?${params.toString()}`, { scroll: false })
    },
    [param, pathname, router],
  )
  return { number, desk: column.split, column, open, back, keep }
}

/**
 * A list's filter, kept in the address beside the view (`?state=closed`,
 * `?label=bug`), so a reload, a link and Back to the request read keep it.
 * Choosing one is not a step Back returns from, as the view is not: the
 * entry is replaced, and the default leaves the address. The page drops it
 * with the view's other places when the reader moves to another view.
 */
export function useAddressFilter<T extends string>(
  name: "state" | "label",
  fallback: T,
  allowed?: readonly T[],
): [T, (next: T) => void] {
  const search = useSearchParams()
  const raw = search.get(name)
  const value =
    raw && (!allowed || (allowed as readonly string[]).includes(raw)) ? (raw as T) : fallback
  const set = useCallback(
    (next: T) => {
      const url = new URL(window.location.href)
      if (next === fallback) url.searchParams.delete(name)
      else url.searchParams.set(name, next)
      if (url.href !== window.location.href) {
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
      }
    },
    [name, fallback],
  )
  return [value, set]
}

/**
 * A row's labels, drawn only where the list is wide enough for them beside
 * the second line (`@md`, 28rem, a list widened past its default), and never
 * wrapping: a row is one height at every width.
 */
export function RepoRowLabels({ labels }: { labels: GitHubLabel[] }) {
  if (labels.length === 0) return null
  return (
    <span className="hidden shrink-0 items-center gap-1 @md/list:flex">
      {labels.slice(0, 2).map((label) => (
        <LabelTag key={label.name} label={label} />
      ))}
    </span>
  )
}

/** The two panes, and the handle between them. */
export function RepoListWorkbench({
  name,
  column,
  opened,
  head,
  list,
  stale,
  detail,
  slot,
}: {
  /** What the list holds ("Pull requests"): the list pane's name. */
  name: string
  column: ReturnType<typeof useSideColumn>
  /** The one opened from the list, which a phone shows in place of it; null for the list. */
  opened: number | null
  /** The list's head strip: its filters and its one command. */
  head: React.ReactNode
  list: React.ReactNode
  /** The strip saying the rows are the last reading, under the head (`Stale`). */
  stale?: React.ReactNode
  detail: React.ReactNode
  slot: string
}) {
  // The row the two panes share is measured, because the sidebar opens and
  // closes beside them: a list width kept from a wide screen gives way here.
  const { rowRef, side, most, resize, resetWidth } = column
  const listPane = useRef<HTMLDivElement>(null)
  const detailPane = useRef<HTMLDivElement>(null)
  usePaneFocus(opened, listPane, detailPane)
  return (
    <div ref={rowRef} className="flex min-h-0 min-w-0 flex-1" data-slot={slot}>
      <Pane
        ref={listPane}
        flush
        aria-label={name}
        role="region"
        data-slot="github-list-pane"
        className={cn(
          "relative shrink-0 @max-split/tool:w-full @max-split/tool:flex-1 @split/tool:w-(--list-side) @split/tool:border-r @split/tool:border-hairline",
          paneShown(opened === null, "tool"),
        )}
        style={{ "--list-side": `${side}px` } as React.CSSProperties}
      >
        <PaneHeader className={LIST_HEAD}>{head}</PaneHeader>
        {stale}
        <div className="@container/list min-h-0 flex-1 overflow-y-auto">{list}</div>
        <ResizeHandle
          side="left"
          label={`${name} width`}
          value={side}
          min={SIDE.min}
          max={most}
          onChange={resize}
          onReset={resetWidth}
          className="absolute inset-y-0 -right-1 z-sticky lg:hidden @split/tool:block"
        />
      </Pane>
      <Pane
        ref={detailPane}
        flush
        data-slot="github-detail-pane"
        className={cn("@container/detail min-w-0 flex-1", paneShown(opened !== null, "tool"))}
      >
        {detail}
      </Pane>
    </div>
  )
}

/**
 * Where the keyboard goes when one pane takes the other's place:
 * a row pressed is hidden with its list, so the keyboard would be left on
 * nothing. Opening one puts it on the back arrow at the head of what opened;
 * the back arrow puts it on the row of the one just read.
 */
function usePaneFocus(
  opened: number | null,
  listPane: React.RefObject<HTMLDivElement | null>,
  detailPane: React.RefObject<HTMLDivElement | null>,
) {
  const before = useRef(opened)
  useEffect(() => {
    const was = before.current
    before.current = opened
    const gone = opened === null ? detailPane.current : listPane.current
    if (was === opened || !gone || getComputedStyle(gone).display !== "none") return
    const active = document.activeElement
    if (active && active !== document.body && !gone.contains(active)) return
    const target =
      opened === null
        ? (listPane.current?.querySelector<HTMLElement>(`[data-number="${was}"] button`) ??
          listPane.current?.querySelector<HTMLElement>("[data-slot=github-list-row] button"))
        : detailPane.current?.querySelector<HTMLElement>("[data-slot=pane-header] button")
    target?.focus({ preventScroll: opened !== null })
  }, [opened, listPane, detailPane])
}

/** Moving along the rows: the arrows, Home and End, from a row's button. */
const ROW_KEYS: Record<string, (at: number, last: number) => number> = {
  ArrowDown: (at, last) => Math.min(at + 1, last),
  ArrowUp: (at) => Math.max(at - 1, 0),
  Home: () => 0,
  End: (_, last) => last,
}

function moveAlongRows(event: React.KeyboardEvent<HTMLElement>) {
  const step = ROW_KEYS[event.key]
  if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>("[data-slot=github-list-row] > button"),
  )
  const at = rows.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return
  event.preventDefault()
  rows[step(at, rows.length - 1)].focus()
}

/**
 * The reading pane while nothing is read in it, on a desk: its head strip at
 * its height, so the hairline under the list's head runs on, and while the
 * list is read the rows the one read will stand on, so the pane holds still
 * as the first row lands in it (D11).
 */
export function RepoDetailEmpty({ reading }: { reading: boolean }) {
  return (
    <>
      <PaneHeader className={LIST_HEAD} />
      {reading && (
        <div className="px-4 py-4 md:px-5 md:py-5">
          <LoadingRows rows={4} />
        </div>
      )}
    </>
  )
}

/**
 * The list's rows in their four states: rows of the loaded pitch while the
 * first page is read, the failure with Try again, one line when there is
 * nothing, and the rows with Show more at the foot (or, where the next page
 * failed, that failure in its place, its Try again reading that page).
 */
export function RepoListBody({
  pages,
  empty,
  label,
  children,
}: {
  pages: {
    items: unknown[]
    loading: boolean
    error?: Error
    reload: () => void
    hasMore: boolean
    more: () => void
  }
  empty: string
  /** The list's name for a screen reader ("Open pull requests"). */
  label: string
  children: React.ReactNode
}) {
  if (pages.error && pages.items.length === 0) {
    return (
      <div className="p-3">
        <ErrorState error={pages.error} onRetry={pages.reload} retryable />
      </div>
    )
  }
  if (pages.loading && pages.items.length === 0) return <RepoListSkeleton />
  if (pages.items.length === 0) return <EmptyNote>{empty}</EmptyNote>
  return (
    <div className="pb-3" onKeyDown={moveAlongRows}>
      <ul aria-label={label} className="flex flex-col gap-0.5 p-1.5">
        {children}
      </ul>
      {pages.error ? (
        <div className="px-1.5 pt-1.5" data-slot="github-list-more-failed">
          <ErrorState error={pages.error} onRetry={pages.more} retryable />
        </div>
      ) : (
        <ShowMore pages={pages} />
      )}
    </div>
  )
}

/** Rows standing where the list's rows will, at their height, while the first page is read. */
function RepoListSkeleton() {
  return (
    <div aria-busy role="status" aria-label="Loading" className="flex flex-col gap-0.5 p-1.5">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="flex h-14 items-center gap-2.5 px-2.5">
          <Skeleton className="size-4 shrink-0 rounded-full" />
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-3/4 rounded-sm" />
            <Skeleton className="h-3 w-1/2 rounded-sm" />
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * One row, one height in every state: the state's mark, the number and the
 * title over who and when, and at most a tag or a count at the end. The
 * one open is the accent fill; nothing grows under it.
 */
export function RepoListRow({
  current,
  onOpen,
  mark,
  number,
  title,
  time,
  meta,
  trailing,
  kind,
}: {
  current: boolean
  onOpen: () => void
  mark: React.ReactNode
  number: number
  title: string
  /** When it last moved, at the title line's end. */
  time: React.ReactNode
  /** The second line: who, and for a request which branch into which. */
  meta: React.ReactNode
  /** A draft tag, labels, a comment count: the second line's end, never wrapping. */
  trailing?: React.ReactNode
  /** What the row is, said to a screen reader before its state and title: "Pull request". */
  kind: string
}) {
  return (
    <li className="min-w-0" data-slot="github-list-row" data-number={number}>
      <button
        type="button"
        aria-current={current || undefined}
        onClick={onOpen}
        className={cn(
          "flex h-14 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left focus-ring-inset transition-colors",
          current ? rowChosen : "hover:bg-row-hover",
        )}
      >
        <span className="sr-only">{kind} </span>
        <span className="flex shrink-0 self-start pt-2">{mark}</span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              <span className="numeric text-muted-foreground">#{number}</span> {title}
            </span>
            <span className="numeric shrink-0 text-hint text-muted-foreground">{time}</span>
          </span>
          {/* The line is a label's height whether or not one is drawn on it,
              so a row with labels or a draft tag sets its words where the
              rows without them do. */}
          <span className="mt-0.5 flex h-5 min-w-0 items-center gap-2 text-hint text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{meta}</span>
            {trailing}
          </span>
        </span>
      </button>
    </li>
  )
}

/**
 * The detail pane's head: the way back on a phone, the state, the number
 * and the title. When the pane is narrow, the title gets two lines and
 * the action stays beside the state on a separate line.
 */
export function RepoDetailHead({
  back,
  backLabel,
  state,
  number,
  title,
  failed,
  children,
}: {
  back: () => void
  backLabel: string
  state?: React.ReactNode
  number: number
  /** Undefined while it is read: a bar stands where it will. */
  title?: string
  /** The read failed (its body says why): no bar stands for a title that is not coming. */
  failed?: boolean
  children?: React.ReactNode
}) {
  return (
    <PaneHeader className="min-h-11 gap-2 px-3 @max-md/detail:flex-wrap @max-md/detail:gap-y-0 @max-md/detail:pl-4 @md/detail:h-11">
      <div className="contents @max-md/detail:flex @max-md/detail:min-h-11 @max-md/detail:w-full @max-md/detail:items-center @max-md/detail:gap-2">
        <PaneBack until="tool" label={backLabel} onClick={back} className="@max-md/detail:-ml-2" />
        <h2
          className="min-w-0 flex-1 text-body font-semibold @max-md/detail:line-clamp-2 @max-md/detail:wrap-anywhere @md/detail:order-1 @md/detail:truncate"
          title={title ? `#${number} ${title}` : undefined}
        >
          <span className="numeric text-muted-foreground">#{number}</span>{" "}
          {title ??
            (!failed && (
              <Skeleton className="inline-block h-3.5 w-36 max-w-[60%] rounded-sm align-middle" />
            ))}
        </h2>
      </div>
      {state ?? (!failed && <Skeleton className="h-3.5 w-14 rounded-sm" />)}
      <span className="order-2 ml-auto flex shrink-0 items-center gap-1.5 @max-md/detail:min-h-11 pointer-coarse:gap-3">
        {children}
      </span>
    </PaneHeader>
  )
}

/** The detail's body: its own scroller, in the pane's padding. */
export function RepoDetailBody({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" role="region" aria-label={label}>
      <div className="flex min-w-0 flex-col gap-6 px-4 py-4 md:px-5 md:py-5">{children}</div>
    </div>
  )
}

/** The shared reading order. The issue and pull controllers still decide
 * what can be done, and only a pull has branches, checks and reviews. */
export function RepoDetailSummary({
  kind,
  item,
  repoUrl,
  facts,
  children,
}: {
  kind: "pull" | "issue"
  item: { number: number; body?: string; updatedAt: string; labels: GitHubLabel[] }
  repoUrl: string
  facts: React.ReactNode
  children?: React.ReactNode
}) {
  const now = useNow(60_000)
  return (
    <RepoDetailBody label={(kind === "pull" ? "Pull request #" : "Issue #") + item.number}>
      <div className="flex min-w-0 flex-col gap-6" data-slot={`github-${kind}`}>
        <FactLine className="text-hint text-muted-foreground" data-slot={`github-${kind}-facts`}>
          {facts}
          <Fact className="numeric" title={timestamp(item.updatedAt)}>
            updated {ago(Date.parse(item.updatedAt), now)}
          </Fact>
          {item.labels.length > 0 && (
            <Fact>
              <span className="inline-flex max-w-full flex-wrap items-center gap-1 align-middle">
                {item.labels.map((label) => (
                  <LabelTag key={label.name} label={label} />
                ))}
              </span>
            </Fact>
          )}
        </FactLine>
        <div className="min-w-0 wrap-anywhere">
          {item.body?.trim() ? (
            <Markdown source={item.body} repoUrl={repoUrl} sameTab />
          ) : (
            <p className="text-body text-muted-foreground">No description.</p>
          )}
        </div>
        {children}
      </div>
    </RepoDetailBody>
  )
}
