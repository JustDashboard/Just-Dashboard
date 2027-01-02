"use client"

import { useMemo, useState } from "react"
import { Trash, Warning } from "@/components/icons"
import { notify } from "@/lib/toast"
import { get } from "@/lib/api"
import { bytes } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { CleanupCategory, CleanupPreview } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { PanelBody, PanelFooter } from "@/components/panel"
import { BLED_LINES } from "@/components/docker/owned-row"
import { ROW_BLEED } from "@/components/row-list"
import { Section } from "@/components/section"
import { Explain } from "@/components/explain"
import { ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { useConfirm } from "@/components/confirm-dialog"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  cleanupPreview,
  cleanupScope,
  cleanupSelection,
  sendCleanup,
  type CleanupScope,
} from "@/components/docker/cleanup-scope"
import {
  cleanupAside,
  cleanupFreesTheirImages,
  cleanupFreesTheirUntagged,
  type CleanupAside,
} from "@/components/docker/images"

/**
 * Cleanup as a decision rather than a button.
 *
 * "Prune" is one word for five sweeps with five different blast radii, one of
 * which deletes databases. A single button labelled with it is either too timid
 * to help — dangling images only, which on a host that redeploys through
 * compose frees nothing — or too dangerous to press.
 *
 * So each category states what it holds, what removing it gives back, and what
 * that costs, and the operator picks. Volumes are on the list because leaving
 * them out sends people hunting for missing disk in the wrong place, and are
 * never selected by default because they are the one category that is the data.
 */
export function CleanupPanel({ onDone, className }: { onDone?: () => void; className?: string }) {
  const preview = usePoll<CleanupPreview>(
    (signal) => get<CleanupPreview>(cleanupPreview, undefined, signal),
    120_000,
  )
  const { data, error, loading, refresh } = preview
  const { confirm, dialog } = useConfirm(preview, preview)
  // `null` means "nothing has been chosen yet", which is not the same as "the
  // empty selection" — the default below is derived from the preview rather
  // than written into state by an effect, so it appears with the data instead
  // of one render after it.
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const [busy, setBusy] = useState(false)

  const selected = useMemo(() => cleanupSelection(data?.categories ?? [], picked), [picked, data])
  const { chosen, total, destroys, comesTo } = cleanupScope(data?.categories, selected)

  const toggle = (key: string) => {
    const next = new Set(selected)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setPicked(next)
  }

  const run = () =>
    confirm((now) => {
      const sweep = cleanupScope(now.data?.categories, selected)
      const { chosen, total, destroys } = sweep
      const reach = new Set(sweep.keys)
      const waiting =
        now.error || now.loading || !now.data
          ? "Docker could not confirm what would be removed. Wait for a new preview or cancel."
          : !sweep.comesTo
            ? "A selected category is no longer available. Cancel and review the cleanup again."
            : undefined
      return {
        title: selected.has("volumes")
          ? "Remove volumes and reclaim disk"
          : `Reclaim ${bytes(total)}`,
        confirmLabel: "Remove",
        workingLabel: "Reclaiming Docker space…",
        held: Boolean(waiting),
        comesTo: waiting ? comesTo : sweep.comesTo,
        description: waiting || (
          <>
            <ul className="space-y-1.5 text-body">
              {chosen.map((c) => (
                <li key={c.key} className={cn(c.destroys && "text-destructive")}>
                  <b>{c.label}</b> — {c.items} {c.items === 1 ? "item" : "items"}
                  {c.reclaimable > 0 && `, ${bytes(c.reclaimable)}`}
                  <span className="block text-muted-foreground">
                    {c.key === "containers" && reach.has("volumes")
                      ? "Removing the containers deletes their writable layers and can leave their volumes unused."
                      : c.cost}
                  </span>
                  {c.examples.length > 0 && (
                    <span className="block font-id text-hint wrap-anywhere">
                      {c.examples.join(", ")}
                      {c.items > c.examples.length && ` and ${c.items - c.examples.length} more`}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {cleanupFreesTheirImages(reach) && (
              <p>The images the stopped containers were made from go with them.</p>
            )}
            {cleanupFreesTheirUntagged(reach) && (
              <p>Any untagged image only the stopped containers use goes with them.</p>
            )}
            {reach.has("volumes") && (
              <p>
                Docker deletes all eligible volumes that are unused when the cleanup runs.
                {reach.has("containers") &&
                  " That includes volumes left unused by removing stopped containers first."}
              </p>
            )}
            {!destroys && <p>No volume is touched.</p>}
          </>
        ),
        action: async (phrase) => {
          if (waiting) throw new Error(waiting)
          setBusy(true)
          try {
            await runCleanup(sweep, phrase)
            setPicked(null)
            onDone?.()
            return "reported" as const
          } finally {
            refresh()
            setBusy(false)
          }
        },
      }
    })

  return (
    // One group: the rows to choose from, and under them the figure they add up
    // to beside its command. It stands where the overview has its Disk otherwise.
    <Section
      grouped
      label="Docker cleanup"
      title="Docker cleanup"
      className={cn("animate-rise", className)}
    >
      {/* Where the group is narrow a row's name has a line of its own, as in the
          Images page's review of the same rows. */}
      <PanelBody flush className="@container/reclaim">
        {loading && !data ? (
          <LoadingRows rows={4} className="px-5 py-3" />
        ) : error && !data ? (
          <ErrorState error={error} onRetry={refresh} retryable className="m-3" />
        ) : (
          <ul className={BLED_LINES}>
            {(data?.categories ?? []).map((category) => (
              <CategoryRow
                key={category.key}
                category={category}
                selected={chosen.includes(category)}
                onToggle={() => toggle(category.key)}
                aside={category.items > 0 ? cleanupAside(category.key, selected) : undefined}
              />
            ))}
          </ul>
        )}
      </PanelBody>
      {/* With nothing read there is nothing to reclaim or to have selected. */}
      {!(error && !data) && (
        <PanelFooter>
          <span className="text-body">
            {!data ? null : chosen.length === 0 ? (
              <span className="text-muted-foreground">Nothing selected.</span>
            ) : (
              <>
                <b className="numeric">{bytes(total)}</b>
                <span className="text-muted-foreground">
                  {" "}
                  from {chosen.length} {chosen.length === 1 ? "category" : "categories"}
                </span>
              </>
            )}
          </span>
          <Button
            size="sm"
            variant={destroys ? "danger" : "outline"}
            className="ml-auto"
            disabled={busy || loading || Boolean(error) || !comesTo}
            onClick={run}
          >
            <Trash className="size-3.5" />
            {chosen.length === 0
              ? "Reclaim"
              : destroys
                ? `Remove · Reclaim ${bytes(total)}`
                : `Reclaim ${bytes(total)}`}
          </Button>
        </PanelFooter>
      )}
      {dialog}
    </Section>
  )
}

/**
 * Runs the chosen categories and says how it went: what the daemon freed,
 * not the estimate that prompted the press, and any part that refused. The
 * overview's cleanup and the Images page's Reclaim run it the same way.
 */
export async function runCleanup(sweep: CleanupScope, phrase?: string) {
  const res = await sendCleanup(sweep, phrase)
  const failed = res.reports.filter((r) => r.error)
  // Removing a tag or a network can succeed without freeing a single byte.
  if (failed.length && res.reclaimed === 0 && !res.reports.some((report) => report.items.length)) {
    notify.error(`Nothing was removed — ${failed.map((f) => f.error).join("; ")}`)
  } else if (failed.length) {
    notify.warning(`Reclaimed ${bytes(res.reclaimed)}; some parts did not run`, {
      description: failed
        .map((report) => (report.kind ? `${report.kind}: ${report.error}` : report.error))
        .join("; "),
    })
  } else {
    notify.success(
      res.reclaimed > 0
        ? `Reclaimed ${bytes(res.reclaimed)}`
        : "Removed what was selected; it was occupying no measurable space",
    )
  }
  return res
}

/**
 * One category, with its full name in the Images review.
 *
 * It used to be a block: a label, the cost sentence wrapped to however many
 * lines it happened to need, and — for the two categories that have them — a
 * line of example names. Three row heights in one list, with the size and the
 * item count top-aligned against the tallest of them, so the numbers the panel
 * exists to compare never lined up with each other. Four of the six rows were
 * "Nothing in this category. — 0 items" at half opacity, and they were the
 * tallest thing on screen saying the least.
 *
 * The row is now the comparison — name, size, count, in fixed columns — and
 * the reasoning is behind the `?`, which is where the rest of this feature
 * puts a paragraph. Nothing was dropped: the cost sentence and the examples
 * are both in the hover card, and the examples are no longer truncated to fit
 * a line.
 */
export function CategoryRow({
  category,
  selected,
  onToggle,
  disabled,
  aside,
}: {
  category: CleanupCategory
  selected: boolean
  onToggle: () => void
  /** A run is under way: what it was started on holds still. */
  disabled?: boolean
  /** What the row goes with or takes with it as the choice stands (`cleanupAside`). */
  aside?: CleanupAside
}) {
  const empty = category.items === 0
  return (
    <li
      className={cn(
        "flex min-w-0 items-center gap-3 py-2.5",
        "@max-md/reclaim:grid @max-md/reclaim:grid-cols-[auto_minmax(0,1fr)] @max-md/reclaim:gap-y-1",
        "@max-3xs/reclaim:compact-toolbar @max-3xs/reclaim:gap-x-2",
        ROW_BLEED,
        category.destroys && !empty && "bg-wash-danger",
      )}
    >
      <Checkbox
        id={`cleanup-${category.key}`}
        className="@max-3xs/reclaim:justify-self-center"
        checked={selected}
        disabled={empty || disabled || aside?.held === true}
        onCheckedChange={onToggle}
      />
      {/* The question mark stays outside the label so a press never changes
          the choice. At large text sizes it moves below the checkbox to
          leave whole words of the category on each line. */}
      <div className="flex min-w-0 flex-1 items-center gap-2 @max-3xs/reclaim:contents">
        <label
          htmlFor={`cleanup-${category.key}`}
          className="flex min-w-0 items-center gap-2 text-body font-medium @max-3xs/reclaim:pointer-coarse:min-h-11"
        >
          {/* The name stays whole beside the words, which give way first. */}
          <span
            className={cn(
              "truncate @max-md/reclaim:wrap-anywhere @max-md/reclaim:whitespace-normal",
              // Nothing to clear: its words step back in ink.
              empty && "text-muted-foreground",
              aside?.words && "sm:shrink-0 @max-md/reclaim:shrink",
            )}
          >
            {category.label}
          </span>
          {/* Said beside the name, and on a phone only to a reader, with the
              whole sentence a tap away under the `?`: the box that cannot be
              cleared says why, and one that takes more says what. */}
          {aside?.words && (
            <span className="min-w-0 truncate font-normal text-muted-foreground max-sm:sr-only @max-md/reclaim:sr-only">
              {aside.words}
            </span>
          )}
          {/* Beside the name from `sm`. On a phone it stood there in full and
              left the label one letter ("V…"), so there the words take the
              item count's column instead, the figure a phone needs least. */}
          {category.destroys && (
            <>
              <Tag tone="danger" icon={Warning} className="max-sm:hidden">
                destroys data
              </Tag>
              {/* Still the checkbox's name on a phone, where the words drawn
                  stand in another column. */}
              <span className="sr-only sm:hidden">, destroys data</span>
            </>
          )}
        </label>
        <CategoryExplain category={category} empty={empty} aside={aside} />
      </div>
      {/* Fixed columns rather than an auto-sized pair, so eight gigabytes and a
          dash sit on the same right edge. In the narrower Reclaim review,
          keep both readings together beneath the full category name. */}
      <div className="contents @max-md/reclaim:col-start-2 @max-md/reclaim:flex @max-md/reclaim:min-w-0 @max-md/reclaim:flex-wrap @max-md/reclaim:items-baseline @max-md/reclaim:gap-x-3">
        <span
          className={cn(
            "numeric w-20 shrink-0 text-right text-body font-medium @max-md/reclaim:w-auto @max-md/reclaim:text-left",
            empty && "text-faint",
          )}
        >
          {category.reclaimable > 0 ? bytes(category.reclaimable) : "—"}
        </span>
        <span
          className={cn(
            "numeric w-16 shrink-0 text-right text-hint text-muted-foreground max-sm:w-24 @max-md/reclaim:w-auto @max-md/reclaim:text-left",
            empty && "text-faint",
          )}
        >
          {category.destroys ? (
            <>
              <span aria-hidden className="text-destructive sm:hidden">
                destroys data
              </span>
              <span className="max-sm:hidden">
                {category.items} {category.items === 1 ? "item" : "items"}
              </span>
            </>
          ) : (
            <>
              {category.items} {category.items === 1 ? "item" : "items"}
            </>
          )}
        </span>
      </div>
    </li>
  )
}

/**
 * What removing this category costs, and what is in it.
 *
 * The cost sentence is the whole decision — "a rollback would have to pull
 * again" is the reason somebody leaves images alone — so it is one gesture
 * away rather than gone. The examples come with it because "which images?" is
 * the immediate next question and the row has no room to answer it.
 */
function CategoryExplain({
  category,
  empty,
  aside,
}: {
  category: CleanupCategory
  empty: boolean
  aside?: CleanupAside
}) {
  return (
    <Explain
      glyph="question"
      className="@max-md/reclaim:m-0 @max-3xs/reclaim:justify-self-center @max-md/reclaim:pointer-coarse:m-0"
      label={`What removing ${category.label} costs`}
      entry={{
        title: category.label,
        body: (
          <div className="space-y-1.5">
            <p>{empty ? "Nothing on this server is in this category right now." : category.cost}</p>
            {aside && <p>{aside.why}</p>}
            {category.examples.length > 0 && (
              <p className="font-id text-hint wrap-anywhere">
                {category.examples.join(", ")}
                {category.items > category.examples.length &&
                  ` and ${category.items - category.examples.length} more`}
              </p>
            )}
          </div>
        ),
      }}
    />
  )
}
