import { Archive, RefreshClockwise, type Icon } from "@/components/icons"
import { LogoGlyph } from "@/components/logo"
import { ProductLogo } from "@/components/product-logo"
import { cn } from "@/lib/utils"

/**
 * What a shared thing is drawn as: a product's own logo, this dashboard's J, or — for a kind no
 * product names — a glyph in the kind's lane hue, the way the Schedule band colours its kinds.
 * None of the hues is red or amber, so no kind reads as one that failed.
 */
export type Mark = { product?: string; glyph?: Icon; hue?: string; brand?: boolean }

const TILE =
  "flex shrink-0 items-center justify-center rounded-lg border border-hairline bg-background"

export function MarkTile({
  mark,
  size = "sm",
  className,
}: {
  mark: Mark
  size?: "sm" | "md"
  className?: string
}) {
  if (mark.product) return <ProductLogo id={mark.product} size={size} className={className} />
  const Glyph = mark.glyph
  return (
    <span aria-hidden className={cn(TILE, size === "sm" ? "size-8" : "size-10", className)}>
      {mark.brand || !Glyph ? (
        <LogoGlyph className={cn("w-auto text-brand", size === "sm" ? "h-4" : "h-5")} />
      ) : (
        <Glyph className={size === "sm" ? "size-4" : "size-5"} style={{ color: mark.hue }} />
      )}
    </span>
  )
}

/** The regular J on a sunken square identifies a link to either peer. */
export function LinkTile() {
  return <MarkTile mark={{ brand: true }} size="md" className="bg-surface-sunken" />
}

/**
 * A command a peer ran here, drawn as what it acts on: Docker for a container
 * or a stack, this dashboard itself. Connect's and the Hub's Activity
 * sections each carried a copy of this, word for word.
 */
export function commandMark(kind: string): Mark {
  if (kind.startsWith("dashboard.")) return { brand: true }
  if (kind.startsWith("container.")) return { product: "docker" }
  if (kind.startsWith("stack.")) return { product: "docker-compose" }
  if (kind.startsWith("backup.")) return { glyph: Archive, hue: "var(--tag-violet)" }
  return { glyph: RefreshClockwise, hue: "var(--tag-blue)" }
}

/** How a command ended, as the `Status` at its row's far end. */
export const COMMAND_STATUS = {
  succeeded: { tone: "running", label: "Succeeded" },
  failed: { tone: "danger", label: "Failed" },
  refused: { tone: "warning", label: "Refused" },
} as const

/** An Activity row, on the section's own edge under its title: the rows open nothing, so no bleed. */
export const ACTIVITY_ROW = "px-0 py-2.5"
