"use client"

import { useId } from "react"
import Link from "@/components/link"
import { cn } from "@/lib/utils"
import { Section } from "@/components/section"
import { RowList, RowsSkeleton, ROW_BLEED } from "@/components/row-list"

/** One thing beside the subject: what it is to the subject, its name, and a fact or two. */
export type NeighbourNode = {
  id: string
  /** The thing's glyph or product logo, at the line's own size. */
  icon: React.ReactNode
  /** Its state, a `StatusDot`, before its name. */
  dot?: React.ReactNode
  /** What it is to the subject: "Started by it", "Main process", "Needs". */
  eyebrow: string
  title: React.ReactNode
  hint?: React.ReactNode
  /** The node is what is wrong. */
  tone?: "warning" | "danger"
  /** Where a press on it goes. */
  open?: () => void
  href?: string
  label?: string
}

export type NeighbourLane = {
  title: string
  nodes: NeighbourNode[]
  /** Said in the lane's place when it has nothing. */
  empty: React.ReactNode
}

/**
 * What stands on either side of a thing, as two lists side by side: what
 * supervises and started a process and what it started, listens on and
 * writes; what a package needs and what it gives the server. One layout on
 * the process, service, PM2 and package pages, so a reader who has read one
 * has read the others. It was a wired picture on each; a page opens on its
 * identity and its facts, and the lists say in words what the lines said.
 *
 * `loading` holds both lists as that many waiting rows; `listClassName` is
 * for a page that holds the lists at one height loading and loaded (D11).
 */
export function Neighbours({
  title,
  left,
  right,
  loading,
  listClassName,
}: {
  title: string
  left: NeighbourLane
  right: NeighbourLane
  loading?: { rows: number }
  listClassName?: string
}) {
  return (
    <Section title={title}>
      <div
        role="group"
        aria-label={title}
        data-slot="neighbours"
        data-loading={loading ? true : undefined}
        className="grid min-w-0 gap-x-8 gap-y-6 lg:grid-cols-2 [&>*]:min-w-0"
      >
        <Lane lane={left} loading={loading} className={listClassName} />
        <Lane lane={right} loading={loading} className={listClassName} />
      </div>
    </Section>
  )
}

function Lane({
  lane,
  loading,
  className,
}: {
  lane: NeighbourLane
  loading?: { rows: number }
  className?: string
}) {
  return (
    <div>
      <p className="eyebrow mb-1">
        {lane.title}
        {lane.nodes.length > 0 && (
          <>
            {" "}
            <span className="numeric ml-0.5 font-medium tracking-normal text-faint">
              {lane.nodes.length}
            </span>
          </>
        )}
      </p>
      <div className={className}>
        {loading ? (
          <RowsSkeleton rows={loading.rows} mark={false} />
        ) : lane.nodes.length === 0 ? (
          <p className="py-3 text-body text-muted-foreground">{lane.empty}</p>
        ) : (
          <RowList reflow aria-label={lane.title}>
            {lane.nodes.map((node) => (
              <NeighbourRow key={node.id} node={node} />
            ))}
          </RowList>
        )}
      </div>
    </div>
  )
}

function NeighbourRow({ node }: { node: NeighbourNode }) {
  // A node named by its `label` ("Open the PM2 daemon, PID 900") is a link or
  // button laid over the row whose only content is that name, and the row's
  // words are its description. An `aria-label` over the visible words failed
  // WCAG 2.5.3 (axe `label-content-name-mismatch`): the name held words the
  // reader could not see and lacked the ones they could.
  const shown = useId()
  const pressable = Boolean(node.href || node.open)
  const labelled = Boolean(node.label && pressable)
  const words = (
    <span id={labelled ? shown : undefined} className="block min-w-0 flex-1">
      <span className="flex min-w-0 items-center gap-1.5 text-body font-medium">
        {node.dot && <span className="flex shrink-0">{node.dot}</span>}
        <span className="min-w-0 flex-1 truncate @max-3xs/rows:wrap-anywhere @max-3xs/rows:whitespace-normal">
          {node.title}
        </span>
      </span>
      <span className="block truncate text-hint text-muted-foreground @max-3xs/rows:wrap-anywhere @max-3xs/rows:whitespace-normal">
        <span
          className={cn(
            node.tone === "warning" && "text-warning",
            node.tone === "danger" && "text-destructive",
          )}
        >
          {/* A space where there is nothing to say, so every row keeps its two lines. */}
          {node.eyebrow || "\u00a0"}
        </span>
        {node.hint && <> · {node.hint}</>}
      </span>
    </span>
  )
  const face = cn(
    "flex min-w-0 items-center gap-3 px-5 py-3 text-left @max-3xs/rows:gap-2 @max-3xs/rows:px-3",
    ROW_BLEED,
    pressable && "transition-colors hover:bg-row-hover",
  )
  const inner = (
    <>
      <span
        aria-hidden
        className={cn(
          "flex size-5 shrink-0 items-center justify-center text-muted-foreground [&>img]:size-4 [&>svg]:size-4",
          node.tone === "warning" && "text-warning",
          node.tone === "danger" && "text-destructive",
        )}
      >
        {node.icon}
      </span>
      {words}
    </>
  )
  if (labelled) {
    const cover = "absolute inset-0 focus-ring-inset"
    const name = <span className="sr-only">{node.label}</span>
    return (
      <li data-slot="neighbour" className="min-w-0">
        <div className={cn(face, "relative")}>
          {inner}
          {node.href ? (
            <Link href={node.href} aria-describedby={shown} className={cover}>
              {name}
            </Link>
          ) : (
            <button type="button" onClick={node.open} aria-describedby={shown} className={cover}>
              {name}
            </button>
          )}
        </div>
      </li>
    )
  }
  const pressFace = cn(face, pressable && "focus-ring-inset")
  return (
    <li data-slot="neighbour" className="min-w-0">
      {node.href ? (
        <Link href={node.href} className={pressFace}>
          {inner}
        </Link>
      ) : node.open ? (
        <button
          type="button"
          onClick={node.open}
          className={cn(pressFace, "w-full group-data-[plain]/panel:w-[calc(100%+1.5rem)]")}
        >
          {inner}
        </button>
      ) : (
        <div className={face}>{inner}</div>
      )}
    </li>
  )
}
