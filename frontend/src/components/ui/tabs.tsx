"use client"

import * as React from "react"
import { Tabs as TabsPrimitive } from "radix-ui"

import { PageViewContext, usePageViewLayout } from "@/components/page-views"
import { trackClasses, useChosenFace } from "@/components/ui/chosen-face"
import { cn } from "@/lib/utils"

/**
 * Whether the panels here are the one view a strip did not draw (`ViewTabs`
 * with `hideWhenSingle`). Such a panel has no tab to be labelled by: a tab
 * panel pointing at a trigger that is not there has no name, and announces a
 * tab list nobody can reach. So it is a plain box, neither a tab panel nor a
 * tab stop. What the view holds names itself: an account's view is a region
 * named for it, and a second region of that name round it was the same
 * landmark twice.
 */
const LoneView = React.createContext(false)

type TabsProps = React.ComponentProps<typeof TabsPrimitive.Root> & {
  /** Focus can expand a tool to the whole sheet. A workbench keeps its picker in the toolbar. */
  pageViews?: boolean | "focus" | "workbench"
}

function PageTabs({ pageViews, className, children, ...props }: TabsProps) {
  const { frame, layout, className: placement } = usePageViewLayout(pageViews, props.onValueChange)
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      {...props}
      ref={frame}
      data-page-views={typeof pageViews === "string" ? pageViews : "list"}
      data-focused={layout.focused}
      orientation="vertical"
      activationMode="manual"
      className={cn(className, placement)}
    >
      <PageViewContext.Provider value={layout}>
        <LoneView.Provider value={false}>{children}</LoneView.Provider>
      </PageViewContext.Provider>
    </TabsPrimitive.Root>
  )
}

function Tabs({ pageViews, className, orientation = "horizontal", children, ...props }: TabsProps) {
  if (pageViews)
    return (
      <PageTabs {...props} pageViews={pageViews} className={className}>
        {children}
      </PageTabs>
    )
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn("group/tabs flex gap-2 data-[orientation=horizontal]:flex-col", className)}
      {...props}
    >
      {/* A strip of its own inside a lone view's panel draws its tabs again. */}
      <PageViewContext.Provider value={null}>
        <LoneView.Provider value={false}>{children}</LoneView.Provider>
      </PageViewContext.Provider>
    </TabsPrimitive.Root>
  )
}

/**
 * Radix's tabs, drawn as the segmented control inside a form: the same capsule
 * track, height and sliding fill as `Segments`. A page's views are `ViewTabs`
 * (`components/tabs.tsx`), not this.
 */
function TabsList({
  className,
  children,
  ref,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List>) {
  const track = React.useRef<HTMLDivElement | null>(null)
  const face = useChosenFace(track, "[data-state=active]")
  return (
    <TabsPrimitive.List
      ref={(node) => {
        track.current = node
        if (typeof ref === "function") ref(node)
        else if (ref) ref.current = node
      }}
      data-slot="tabs-list"
      className={cn(
        trackClasses,
        // 36px, a form's control height: 4px round a 28px segment, of which 1px
        // is a clear edge that forced colours draw.
        //
        // max-w-full + scroll: four tab labels do not fit on a phone, and a strip
        // that runs off the screen drags the whole page sideways with it. The
        // scrollbar is hidden because the cut-off tab is already the affordance.
        "inline-flex h-9 w-fit max-w-full [scrollbar-width:none] items-center justify-start gap-0.5 overflow-x-auto border border-transparent p-0.75 [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
      {...props}
    >
      {face}
      {children}
    </TabsPrimitive.List>
  )
}

// Forced colours (Windows High Contrast) repaint every fill as the page and
// every ink as the text's, so the chosen tab read as any other. There it takes
// the system's own selection, Highlight under HighlightText, kept from that
// repaint, as the page's tabs do (`components/tabs.tsx`). The ring is inset,
// inside that fill, so there it is HighlightText: a Highlight ring on a
// Highlight fill would not be seen. Whole class names, for Tailwind.
const ACTIVE_FORCED =
  "data-[state=active]:forced-colors:bg-[Highlight] data-[state=active]:forced-colors:text-[HighlightText] data-[state=active]:forced-colors:forced-color-adjust-none data-[state=active]:forced-colors:[--ring:HighlightText]"

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      // The ring is inset: the list scrolls, and a scroller clips a ring drawn
      // outside it.
      className={cn(
        "relative inline-flex h-full flex-1 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-body font-medium whitespace-nowrap text-muted-foreground focus-ring-inset transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-chosen data-[state=active]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "[[data-slot$=-face]~&]:data-[state=active]:bg-transparent",
        ACTIVE_FORCED,
        className,
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  const lone = React.useContext(LoneView)
  const page = React.useContext(PageViewContext)
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 focus-ring", className, page && "min-w-0 pt-0 md:pt-0")}
      {...props}
      // The picker stays mounted when its list closes and still names the content.
      {...(page?.compact && { "aria-labelledby": page.pickerId })}
      // Radix spreads these over its own role, label and tab stop.
      {...(lone && { role: undefined, "aria-labelledby": undefined, tabIndex: undefined })}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, LoneView }
