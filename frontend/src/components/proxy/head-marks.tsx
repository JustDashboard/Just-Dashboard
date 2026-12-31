import { ProductLogos } from "@/components/product-logo"

/**
 * The products a page's head stands for, in the height of its one tile. The
 * ring parts a tile from the one over it, so a tile alone has none.
 */
export function HeadMarks({ ids }: { ids: string[] }) {
  return (
    <span className="flex h-10 shrink-0 items-center">
      <ProductLogos ids={ids} size="md" ring={ids.length > 1 ? undefined : "ring-transparent"} />
    </span>
  )
}
