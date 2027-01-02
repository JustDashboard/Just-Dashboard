"use client"

import { Panel } from "@/components/panel"
import { Cross, MagnifyingGlass } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { ProductGlyph } from "@/components/product-logo"
import { Status, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { previewReading, type IPAMPreview } from "@/lib/network/ipam"
import { ownerProduct } from "@/components/network/ipam/reading"
import { MonoValue } from "@/components/wire/mono-value"

/** Only a known overlap is a refusal; incomplete coverage is a caution, not a pass. */
const TONE: Record<IPAMPreview["status"], DotTone> = {
  known_overlap: "danger",
  unknown_coverage: "warning",
  no_known_overlap: "running",
}

/**
 * Ask whether a prefix overlaps anything the planner knows of, before making
 * a pool or a reservation of it. The answer stays under the field until it is
 * dismissed, with each thing it runs into on a line of its own.
 */
export function IPAMPreviewField({
  value,
  onChange,
  preview,
  busy,
  error,
  onPreview,
  onDismiss,
}: {
  value: string
  onChange: (value: string) => void
  preview?: IPAMPreview
  busy: boolean
  error?: string
  onPreview: () => void
  onDismiss: () => void
}) {
  const reading = preview ? previewReading(preview) : undefined
  return (
    <div className="@container/preview space-y-3">
      <form
        className="flex min-w-0 items-center gap-2 @max-3xs/preview:compact-toolbar @max-3xs/preview:flex-wrap"
        onSubmit={(event) => {
          event.preventDefault()
          if (value.trim() && !busy) onPreview()
        }}
      >
        <div className="max-w-sm min-w-0 flex-1 @max-3xs/preview:basis-full">
          <Input
            aria-label="Prefix to preview"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="font-id placeholder:font-sans"
            disabled={busy}
            placeholder="IPv4 or IPv6 prefix"
            title="10.0.0.0/24 or fd00::/64"
            spellCheck={false}
          />
        </div>
        <Button
          type="submit"
          variant="outline"
          aria-label="Preview overlap"
          className="max-sm:h-11"
          pending={busy}
          disabled={busy || !value.trim()}
        >
          <MagnifyingGlass aria-hidden />
          <span>
            Preview<span className="max-sm:hidden"> overlap</span>
          </span>
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      )}
      {preview && reading && (
        <Panel framed data-testid="ipam-preview" className="gap-2 px-5 py-4">
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:flex">
            <Status tone={TONE[preview.status]} label={reading.label} />
            <MonoValue
              value={preview.prefix}
              className="min-w-0 text-body max-sm:order-last max-sm:col-span-full"
            />
            <IconAction label="Dismiss preview" className="ml-auto" onClick={onDismiss}>
              <Cross />
            </IconAction>
          </div>
          <p className="text-hint text-muted-foreground">{reading.detail}</p>
          {preview.conflicts.length > 0 && (
            <ul aria-label="Overlaps" className="divide-y divide-hairline">
              {preview.conflicts.map((conflict, i) => {
                const product = ownerProduct(conflict.owner)
                return (
                  <li
                    key={i}
                    className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2 font-id text-hint wrap-anywhere"
                    title={`${conflict.prefix} · ${conflict.owner} · ${conflict.resource} · ${conflict.basis}`}
                  >
                    <span className="min-w-0 text-foreground">
                      {product && (
                        <ProductGlyph id={product} className="mr-2 inline align-text-bottom" />
                      )}
                      {conflict.prefix}
                    </span>
                    <span className="min-w-0 text-muted-foreground">
                      {conflict.owner} · {conflict.resource} · {conflict.basis}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="text-hint text-muted-foreground">
            Checked <time dateTime={preview.checkedAt}>{clock(preview.checkedAt)}</time>; native
            creation rechecks current evidence.
          </p>
        </Panel>
      )}
    </div>
  )
}

const clock = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })
