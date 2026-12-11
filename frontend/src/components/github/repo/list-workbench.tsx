"use client"

import { useCallback, useRef } from "react"
import { Pane, PaneHeader } from "@/components/panel"
import { PaneBack, paneShown } from "@/components/phone-panes"
import { ResizeHandle } from "@/components/resize-handle"
import { EmptyNote, ErrorState } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"
import { LabelTag, ShowMore, useOpenParam } from "@/components/github/repo/shared"
import { useBreakpoint } from "@/lib/breakpoints"
import { usePanelSize } from "@/lib/panel-size"
import type { GitHubLabel } from "@/lib/github-types"
import { cn } from "@/lib/utils"

/**
 * Pull requests and Issues as a mail client draws its mail: the list down
 * the left, the one picked read beside it, so reading one never loses the
 * list (they used to replace the list with the thing opened, and a small
 * back button was the only way to the next).
 *
 * The surface runs to the sheet's edges (the shell's workbench box), draws
 * no frame of its own, and has a hairline between its two panes, whose head
 * strips are one height so the hairlines meet. The list keeps the width the
 * reader dragged it to, per view.
 *
 * Below `lg` it is one pane at a time, the whole height: the list, and a row
 * opens the thing as a page of its own with a back arrow in its head.
 */

const SIDE = { base: 384, min: 320, max: 560 }

/** One head strip's height, so the list's and the detail's meet as one rule. */
export const LIST_HEAD = "min-h-11 gap-2 px-3 lg:h-11"

/**
 * Which one is open: `?pull=<n>` or `?issue=<n>` in the address, pushed so
 * Back steps back through what was read. On a desk with nothing in the
 * address the first row is read beside the list, without writing it there,
 * so the pane is never an empty half of the screen; a phone shows the list.
 */
export function useListPick(param: "pull" | "issue") {
  const [value, setValue] = useOpenParam(param)
  const number = value && /^\d+$/.test(value) ? Number(value) : null
  const desk = useBreakpoint("lg")
  // A row pressed here pushed the address, so the phone's back arrow is the
  // browser's Back; an address someone landed on has nothing to go back to.
  const pushed = useRef(false)
  const open = useCallback(
    (n: number) => {
      pushed.current = true
      setValue(String(n))
    },
    [setValue],
  )
  const back = useCallback(() => {
    if (pushed.current) {
      pushed.current = false
      window.history.back()
    } else setValue(null)
  }, [setValue])
  return { number, desk, open, back }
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
  sideKey,
  shown,
  head,
  list,
  detail,
  slot,
}: {
  /** What the list holds ("Pull requests"): the list pane's name. */
  name: string
  /** Where the list's width is kept. */
  sideKey: string
  /** Which pane a phone shows: the list, or the one opened from it. */
  shown: "list" | "detail"
  /** The list's head strip: its filters and its one command. */
  head: React.ReactNode
  list: React.ReactNode
  detail: React.ReactNode
  slot: string
}) {
  const [width, setWidth, resetWidth] = usePanelSize(sideKey, SIDE.base)
  const side = Math.min(Math.max(width, SIDE.min), SIDE.max)
  return (
    <div className="flex min-h-0 min-w-0 flex-1" data-slot={slot}>
      <Pane
        flush
        aria-label={name}
        role="region"
        data-slot="github-list-pane"
        className={cn(
          "relative shrink-0 max-lg:w-full max-lg:flex-1 lg:w-(--list-side) lg:border-r lg:border-hairline",
          paneShown(shown === "list"),
        )}
        style={{ "--list-side": `${side}px` } as React.CSSProperties}
      >
        <PaneHeader className={LIST_HEAD}>{head}</PaneHeader>
        <div className="@container/list min-h-0 flex-1 overflow-y-auto">{list}</div>
        <ResizeHandle
          side="left"
          label={`${name} width`}
          value={side}
          min={SIDE.min}
          max={SIDE.max}
          onChange={(px, commit) => setWidth(Math.min(Math.max(px, SIDE.min), SIDE.max), commit)}
          onReset={resetWidth}
          className="absolute inset-y-0 -right-1 z-sticky max-lg:hidden"
        />
      </Pane>
      <Pane
        flush
        data-slot="github-detail-pane"
        className={cn("min-w-0 flex-1", paneShown(shown === "detail"))}
      >
        {detail}
      </Pane>
    </div>
  )
}

/**
 * The list's rows in their four states: rows of the loaded pitch while the
 * first page is read, the failure with Try again, one line when there is
 * nothing, and the rows with Show more at the foot.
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
    <div className="pb-3">
      <ul aria-label={label} className="flex flex-col gap-0.5 p-1.5">
        {children}
      </ul>
      <ShowMore pages={pages} />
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
    <li className="min-w-0" data-slot="github-list-row">
      <button
        type="button"
        aria-current={current || undefined}
        onClick={onOpen}
        className={cn(
          "flex h-14 w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 text-left focus-ring-inset transition-colors",
          current ? "bg-accent" : "hover:bg-row-hover",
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
          <span className="mt-0.5 flex min-w-0 items-center gap-2 text-hint text-muted-foreground">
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
 * and the title, and the verbs at its end. The title is one line; its whole
 * is on hover.
 */
export function RepoDetailHead({
  back,
  backLabel,
  state,
  number,
  title,
  children,
}: {
  back: () => void
  backLabel: string
  state?: React.ReactNode
  number: number
  /** Undefined while it is read: a bar stands where it will. */
  title?: string
  children?: React.ReactNode
}) {
  return (
    <PaneHeader className={LIST_HEAD}>
      <PaneBack label={backLabel} onClick={back} />
      {state}
      <h2
        className="min-w-0 flex-1 truncate text-body font-semibold"
        title={title ? `#${number} ${title}` : undefined}
      >
        <span className="numeric text-muted-foreground">#{number}</span>{" "}
        {title ?? (
          <Skeleton className="inline-block h-3.5 w-48 max-w-full rounded-sm align-middle" />
        )}
      </h2>
      <span className="flex shrink-0 items-center gap-1.5">{children}</span>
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
