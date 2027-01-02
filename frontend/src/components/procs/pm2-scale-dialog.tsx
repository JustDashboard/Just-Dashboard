"use client"

import { INLINE_LINK } from "@/components/inline-link"
import { useRef, useState } from "react"
import type { PM2Process } from "@/lib/types"
import { post } from "@/lib/api"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useMetrics } from "@/hooks/use-metrics"
import { ChartActivity } from "@/components/icons"
import { validWorkers, WorkerCount } from "@/components/procs/pm2-workers"
import { Modal } from "@/components/modal"
import { ProductLogo, pm2Product } from "@/components/product-logo"
import { Button } from "@/components/ui/button"

/**
 * How many workers a cluster runs: a stepper over the workers themselves,
 * the ones that stay, the ones that will start and the ones that will stop,
 * so the change is seen before it is made — and the host's core count one
 * press away, because one worker per core is the answer most of the time.
 *
 * Any worker of the cluster names it: PM2 scales an application by its name.
 * Mounted only while open, so the count starts from the live figure each time.
 */
export function PM2ScaleDialog({
  process,
  onClose,
  onChanged,
}: {
  process: PM2Process
  onClose: () => void
  onChanged: () => void
}) {
  const { snapshot } = useMetrics()
  const coreCount = snapshot?.cpu?.cores || snapshot?.cpu?.perCore?.length || 0
  const workers = useRef<HTMLInputElement>(null)
  const current = process.instances || 1
  const [draft, setDraft] = useState(String(current))
  const valid = validWorkers(draft, 1)
  const count = valid ? Number(draft) : current
  const [busy, setBusy] = useState(false)
  const change = count - current

  const submit = async () => {
    if (busy || change === 0) return
    setBusy(true)
    try {
      await post(
        `/pm2/${encodeURIComponent(process.name)}/scale`,
        { instances: count },
        { query: { user: process.daemonId, id: process.id } },
      )
      notify.success(`${process.name} scaled to ${plural(count, "worker")}`)
      onChanged()
      onClose()
    } catch (err) {
      notify.error(`Could not scale ${process.name}`, err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      initialFocus={workers}
      onOpenChange={(open) => !busy && !open && onClose()}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <ProductLogo id={pm2Product(process.interpreter)} size="sm" fallback={ChartActivity} />
          <span className="wrap-anywhere">Scale {process.name}</span>
        </span>
      }
      description="Set how many cluster workers run"
      size="sm"
      footer={
        <>
          <span className="mr-auto text-hint text-muted-foreground">
            {!valid
              ? "A whole number from 1 to 128 is required."
              : change === 0
                ? "No change"
                : change > 0
                  ? `Starts ${plural(change, "worker")}; the running ones keep serving.`
                  : `Stops ${plural(-change, "worker")}; the rest keep serving.`}
          </span>
          <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" disabled={change === 0 || busy} onClick={() => void submit()}>
            {busy ? "Scaling…" : `Scale to ${count}`}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="mx-auto max-w-48 space-y-1 text-center">
          <WorkerCount
            ref={workers}
            aria-label="Workers"
            aria-invalid={!valid}
            aria-describedby="workers-now"
            minimum={1}
            value={draft}
            onChange={setDraft}
            disabled={busy}
          />
          <p id="workers-now" className="text-hint text-muted-foreground">
            {plural(current, "worker")} now
          </p>
        </div>

        <WorkerStrip current={current} target={count} />

        {coreCount > 0 && coreCount <= 128 && count !== coreCount && (
          <p className="text-center text-hint text-muted-foreground">
            This host has {plural(coreCount, "core")}.{" "}
            <button
              type="button"
              className={cn(INLINE_LINK, "hit-area font-medium text-foreground")}
              disabled={busy}
              onClick={() => setDraft(String(coreCount))}
            >
              One worker per core
            </button>
          </p>
        )}
      </div>
    </Modal>
  )
}

/**
 * The workers as cells: running and staying, about to start (outlined in the
 * command's blue, rising as they are added), about to stop (struck). Past
 * thirty-two the cells would be specks, so the strip says the number instead.
 */
function WorkerStrip({ current, target }: { current: number; target: number }) {
  const cells = Math.max(current, target)
  if (cells > 32) return null
  return (
    <div
      role="img"
      aria-label={`${current} workers now, ${target} after`}
      className="flex flex-wrap justify-center gap-1.5"
    >
      {Array.from({ length: cells }, (_, index) => {
        const kept = index < Math.min(current, target)
        const added = index >= current
        return (
          <span
            key={index}
            className={cn(
              "h-6 w-3 rounded-sm transition-colors",
              kept && "bg-chart-1",
              added && "animate-rise border border-dashed border-brand bg-brand/10",
              !kept && !added && "border border-hairline bg-muted-foreground/20 opacity-50",
            )}
          />
        )
      })}
    </div>
  )
}
