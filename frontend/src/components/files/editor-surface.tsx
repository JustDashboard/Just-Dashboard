"use client"

import { SidePanel } from "@/components/side-panel"
import { PaneFooter } from "@/components/panel"
import { breakpointQuery, useMediaQuery } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"

/** Only the single-pane touch editor needs to tuck extra fields behind a button. */
export function useCompactEditor() {
  return useMediaQuery(`(pointer: coarse) and ${breakpointQuery("lg", "below")}`)
}

/** The same editor controls occupy a sheet for a quick edit and a pane for a longer visit. */
export function EditorSurface({
  destination,
  title,
  actions,
  footer,
  children,
  ...props
}: React.ComponentProps<typeof SidePanel> & { destination?: boolean }) {
  if (!destination)
    return (
      <SidePanel title={title} actions={actions} footer={footer} {...props}>
        {children}
      </SidePanel>
    )
  // A landscape phone has room beside the commands for Save. Let the pane
  // decide after the shell and safe areas have taken their share of the width.
  const together = !!actions && !!footer
  return (
    <section
      aria-label="File editor"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pointer-coarse:overflow-y-auto",
        together &&
          "grid-cols-main-end grid-rows-[auto_minmax(0,1fr)] @xl/editor:max-lg:landscape:pointer-coarse:grid",
      )}
    >
      {actions && (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-hairline bg-surface-header px-3 py-2 @max-xs/editor:compact-toolbar @max-xs/editor:[--control-compact:max(44px,1.5rem)]">
          {actions}
        </div>
      )}
      <div className="col-span-full row-start-2 flex min-h-0 min-w-0 flex-1 flex-col pointer-coarse:min-h-24 pointer-coarse:overflow-y-auto">
        {children}
      </div>
      {footer && (
        <PaneFooter
          className={cn(
            "col-start-2 row-start-1 flex-wrap justify-end gap-2 px-3 py-2 @max-xs/editor:compact-toolbar @max-xs/editor:[&_button]:px-1.5!",
            together &&
              "@xl/editor:max-lg:landscape:pointer-coarse:border-t-0 @xl/editor:max-lg:landscape:pointer-coarse:border-b",
          )}
        >
          {footer}
        </PaneFooter>
      )}
    </section>
  )
}
