"use client"

import { get } from "@/lib/api"
import type { HostInfo } from "@/lib/types"
import { PURPOSES, type PurposeKey } from "@/lib/sidebar-sections"
import { usePoll } from "@/hooks/use-poll"
import { ProductGlyph, ProductGlyphs, platformProduct } from "@/components/product-logo"

/**
 * The outcome of the first-run question, in words on the arrival screen's
 * plain ground: this server by name and distribution, and what it was set up
 * for, each purpose with the marks of the products it means. It was a picture
 * of the server wired to a card for each purpose; the arrival screens keep
 * only the sign-in card's art.
 */
export function ServerReady({ purposes }: { purposes: readonly PurposeKey[] }) {
  const host = usePoll((signal) => get<HostInfo>("/system/host", undefined, signal), 0, [], {
    key: "/system/host",
  })
  const chosen = PURPOSES.filter((purpose) => purposes.includes(purpose.key))
  const platform = platformProduct(host.data?.platform)

  return (
    <div data-slot="server-ready" className="flex min-w-0 flex-col items-center gap-4 text-center">
      <p className="flex min-w-0 items-center gap-1.5 text-title font-semibold">
        {platform && <ProductGlyph id={platform} className="size-4" />}
        <span className="truncate">{host.data?.hostname ?? "This server"}</span>
      </p>
      <ul
        aria-label="What this server is for"
        className="flex max-w-2xl flex-wrap justify-center gap-x-6 gap-y-2 text-body"
      >
        {chosen.map((purpose) => (
          <li key={purpose.key} className="inline-flex items-center gap-2 whitespace-nowrap">
            <ProductGlyphs ids={[...purpose.products]} />
            {purpose.title}
          </li>
        ))}
      </ul>
    </div>
  )
}
