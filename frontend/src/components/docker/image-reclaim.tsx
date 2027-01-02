"use client"

import { useMemo, useRef, useState } from "react"
import { TextLink } from "@/components/inline-link"
import { Trash } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { CleanupPreview } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { CategoryRow, runCleanup } from "@/components/docker/cleanup"
import { cleanupPreview, cleanupScope } from "@/components/docker/cleanup-scope"
import {
  cleanupAside,
  cleanupReach,
  RECLAIM_CHOSEN,
  reclaimCategories,
  reclaimFailures,
} from "@/components/docker/images"
import { LoadingRows } from "@/components/loading"
import { Modal } from "@/components/modal"
import { ErrorState, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"

/**
 * Reclaim on the Images page: the disk the images and what built them hold
 * that nothing needs, given back from the list's own toolbar.
 *
 * It was a band over the list, a bar of what Docker holds with the part a
 * prune gives back hatched in each kind and a Reclaim on each kind's line and
 * one in its head. The band went with `BarReading`; what it was for stays, as
 * the overview's cleanup decision (`CleanupPanel`) scoped to this page:
 * the button names what it gives back as first offered, and its dialog lists
 * each kind with what it holds, what it gives back and what that costs, to be
 * chosen or not. Every unused image and the build cache are chosen, as the
 * one Reclaim always took; stopped containers are offered and not chosen.
 * What a choice takes with it is drawn chosen and said in its row
 * (`cleanupReach`, `cleanupAside`), and the preview is read again as the
 * dialog opens, so it names what is there now. Docker's own figures
 * throughout, which leave out a layer another image shares.
 */
export function useImageReclaim({ onDone }: { onDone: () => void }) {
  const { can } = useAuth()
  const able = can("destructive")
  const preview = usePoll<CleanupPreview>(
    (signal) => get<CleanupPreview>(cleanupPreview, undefined, signal),
    120_000,
    [],
    { enabled: able, key: cleanupPreview },
  )
  const [open, setOpen] = useState(false)
  // The offer follows the preview until the question opens. A later poll
  // cannot choose another category on the reader's behalf.
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const [reviewed, setReviewed] = useState<string>()
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const [failed, setFailed] = useState<ReturnType<typeof reclaimFailures>>([])

  const categories = useMemo(
    () => reclaimCategories(preview.data?.categories),
    [preview.data?.categories],
  )
  const offered = useMemo(
    () =>
      new Set(
        categories.filter((c) => RECLAIM_CHOSEN.includes(c.key) && c.items > 0).map((c) => c.key),
      ),
    [categories],
  )
  const chosen = picked ?? offered
  const sweep = cleanupScope(categories, chosen)
  const changed = sweep.comesTo !== reviewed
  const held = !able || preview.loading || Boolean(preview.error) || !sweep.comesTo || changed
  // What the sweep reaches: the unused images' prune takes the untagged too.
  const reach = cleanupReach(chosen)
  const total = sweep.total
  const kinds = sweep.keys.length
  const empty = preview.data !== undefined && categories.every((c) => c.items === 0)

  const close = () => {
    if (sending.current) return
    setOpen(false)
    setPicked(null)
    setFailed([])
  }

  const run = async () => {
    if (held || sending.current) return
    sending.current = true
    setBusy(true)
    try {
      const { reports } = await runCleanup(sweep)
      const failures = reclaimFailures(sweep.keys, reports)
      setFailed(failures)
      if (failures.length) {
        const remaining = new Set(failures.map(({ key }) => key))
        setPicked(remaining)
        setReviewed(cleanupScope(categories, remaining).comesTo)
      } else {
        setOpen(false)
        setPicked(null)
      }
      onDone()
    } catch (err) {
      // The dialog stays, with what was chosen, to be tried again.
      notify.error("Could not reclaim the space", err)
    } finally {
      preview.refresh()
      sending.current = false
      setBusy(false)
    }
  }

  const toggle = (key: string) => {
    const next = new Set(chosen)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setPicked(next)
    if (!changed) setReviewed(cleanupScope(categories, next).comesTo)
  }

  const dialog = (
    <Modal
      open={open}
      onOpenChange={(next) => !next && close()}
      title="Reclaim space"
      initialFocus="body"
      progress={busy && { label: "Reclaiming Docker space…" }}
      footer={
        <>
          {/* The run's own words take this place while it goes. */}
          {!busy && (
            <span className="mr-auto text-body @max-md/overlay:basis-full">
              {kinds === 0 ? (
                <span className="text-muted-foreground">Nothing chosen.</span>
              ) : (
                <>
                  <b className="numeric">{bytes(total)}</b>
                  <span className="text-muted-foreground"> from {plural(kinds, "kind")}</span>
                </>
              )}
            </span>
          )}
          <Button
            variant="outline"
            className="@max-2xs/overlay:w-full"
            onClick={close}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="@max-2xs/overlay:w-full"
            onClick={run}
            disabled={held || busy}
            pending={busy}
          >
            {total > 0 ? `Reclaim ${bytes(total)}` : "Reclaim"}
          </Button>
        </>
      }
    >
      {preview.error ? (
        <ErrorState error={preview.error} onRetry={preview.refresh} retryable />
      ) : !preview.data ? (
        <LoadingRows rows={4} />
      ) : (
        <div className="space-y-3">
          {failed.length ? (
            <Notice tone="warning" live="alert" title="Some items could not be removed">
              {failed.map(({ key, error }) => (
                <p key={key}>
                  {categories.find((category) => category.key === key)?.label ?? key} · {error}
                </p>
              ))}
              <p>Review the remaining choices before trying again.</p>
            </Notice>
          ) : (
            <p className="text-body">
              Unused images and build cache start selected when available. Removing stopped
              containers also deletes their local changes.
            </p>
          )}
          <ul
            aria-label="What can be reclaimed"
            className="@container/reclaim divide-y divide-hairline"
          >
            {categories.map((category) => (
              <CategoryRow
                key={category.key}
                category={category}
                selected={reach.has(category.key) && category.items > 0}
                onToggle={() => toggle(category.key)}
                disabled={busy}
                aside={category.items > 0 ? cleanupAside(category.key, chosen) : undefined}
              />
            ))}
          </ul>
          {!busy && chosen.size > 0 && !sweep.comesTo ? (
            <Notice tone="warning" title="A selected category is no longer available">
              Cancel and review the cleanup again.
            </Notice>
          ) : !busy && changed && sweep.comesTo ? (
            <Notice
              tone="warning"
              title="The cleanup changed"
              action={
                <Button size="sm" variant="outline" onClick={() => setReviewed(sweep.comesTo)}>
                  I have read it
                </Button>
              }
            >
              Review what will be removed before continuing.
            </Notice>
          ) : null}
          {/* The one kind not offered, said, so its disk is not looked for here. */}
          <p className="text-hint text-muted-foreground">
            Volumes hold data, so they are removed one at a time from{" "}
            <TextLink href="/docker/volumes">Volumes</TextLink>.
          </p>
        </div>
      )}
    </Modal>
  )

  return {
    /**
     * The toolbar's offer: what Reclaim gives back as first offered (null
     * while that is read), undefined where the reader may not remove.
     */
    offer: able
      ? {
          total: preview.data ? total : preview.error ? 0 : null,
          empty,
          onPress: () => {
            // Read again, so the choice is of what is there now.
            setPicked(offered)
            setReviewed(cleanupScope(categories, offered).comesTo)
            preview.refresh()
            setOpen(true)
          },
        }
      : undefined,
    dialog,
    refresh: preview.refresh,
  }
}

/** The toolbar's Reclaim: the figure it gives back, or that nothing is held that could be. */
export function ReclaimButton({
  offer,
}: {
  offer: { total: number | null; empty: boolean; onPress: () => void }
}) {
  return (
    // Outline, not the brand's face: a removal never is (the identity line's
    // rules), and it is the list's own verb.
    <Button
      size="sm"
      variant="outline"
      data-slot="image-reclaim"
      className="max-w-full @max-3xs/inventory:h-auto @max-3xs/inventory:min-h-11 @max-3xs/inventory:whitespace-normal"
      disabled={offer.total === null || offer.empty}
      onClick={offer.onPress}
    >
      <Trash className="size-3.5" />
      {offer.empty
        ? "Nothing to reclaim"
        : offer.total
          ? `Reclaim ${bytes(offer.total)}`
          : "Reclaim"}
    </Button>
  )
}
