import { cn } from "@/lib/utils"

/**
 * The square of each size, with the corner that belongs to it. For a tile that
 * is not a `Tile`: a mark's loading shape, a photograph, a drawing.
 */
export const TILE = {
  sm: "size-8 rounded-md",
  md: "size-10 rounded-tile-md",
  lg: "size-12 rounded-tile-lg",
} as const

// The glyph or logo each size holds. At no weight of their own, so a size on
// the drawing itself, or one a caller asks for, is the one it takes.
const ART = {
  sm: "[:where(&)_img]:size-4.5 [:where(&)_svg]:size-4",
  md: "[:where(&)_img]:size-6 [:where(&)_svg]:size-4.5",
  lg: "[:where(&)_img]:size-7 [:where(&)_svg]:size-5.5",
} as const

/**
 * The rounded square a logo or a glyph stands on: a product, a project, the
 * kind of a thing. One step up from whatever it is on, by a fill and no edge,
 * so it needs no ground of its own named at the call site.
 */
export function Tile({
  size = "md",
  className,
  ...props
}: React.ComponentProps<"span"> & { size?: keyof typeof TILE }) {
  return (
    <span
      data-slot="tile"
      className={cn(
        "flex shrink-0 items-center justify-center bg-fill text-muted-foreground [&_img]:object-contain",
        TILE[size],
        ART[size],
        className,
      )}
      {...props}
    />
  )
}
