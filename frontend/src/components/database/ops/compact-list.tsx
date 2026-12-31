import { Panel } from "@/components/panel"
import { RowList } from "@/components/row-list"

/**
 * The rows a reading table becomes where it has no room for its columns: one
 * group under the section's title with a hairline between two rows, as every
 * list stands on a phone. Each row brings `COMPACT_ROW` and its own height.
 */
export function CompactList(props: React.ComponentProps<typeof RowList>) {
  return (
    <Panel framed>
      <RowList {...props} />
    </Panel>
  )
}

/** The group's own padding at a row's sides, where its hairlines start and stop. */
export const COMPACT_ROW = "min-w-0 px-5"
