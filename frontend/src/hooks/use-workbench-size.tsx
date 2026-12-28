"use client"

import { useWorkspaceWidth } from "@/hooks/use-workspace-width"

/**
 * The tool needs both pixels (for a saved column size) and rem (for the space
 * its controls take). Observe a rem too, since changing text size need not
 * resize the row or fire a viewport media query.
 */
export function useWorkbenchSize() {
  const [rowRef, width, element] = useWorkspaceWidth()
  const [unitRef, unit] = useWorkspaceWidth()
  const ruler = (
    <div ref={unitRef} aria-hidden className="invisible absolute top-0 left-0 h-0 w-[1rem]" />
  )
  return { rowRef, width, element, rem: unit || 16, ruler }
}
