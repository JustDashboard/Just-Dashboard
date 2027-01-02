"use client"

import * as React from "react"
import { type VariantProps } from "class-variance-authority"
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { useField } from "@/components/form"
import { useEdgeFade } from "@/components/tabs"
import { hitAreaClasses } from "@/components/ui/button"
import { trackClasses, useChosenFace } from "@/components/ui/chosen-face"
import { toggleVariants } from "@/components/ui/toggle"

const ToggleGroupContext = React.createContext<
  VariantProps<typeof toggleVariants> & {
    spacing?: number
    segmented?: boolean
  }
>({
  size: "default",
  variant: "default",
  spacing: 0,
  segmented: false,
})

/**
 * A segment's height inside the track, so the whole control is a button's
 * height: 4px round a segment, of which 1px is a clear edge that forced colours
 * draw. 36/44 at `default` (a form's line), 32/40 at `sm`, 40/48 at `lg`. The
 * press box can extend vertically into the track. Each item reserves its own
 * width.
 */
const SEGMENT_SIZE = {
  default: "h-7 pointer-coarse:h-9",
  sm: "h-6 pointer-coarse:h-8 [&_svg:not([class*='size-'])]:size-3.5",
  lg: "h-8 pointer-coarse:h-10",
} as const

/** Keep the track and its sliding face together inside one horizontal scroller. */
function SegmentViewport({ children, fill }: { children: React.ReactNode; fill: boolean }) {
  const edge = useEdgeFade<HTMLDivElement>()
  return (
    <div
      {...edge}
      data-slot="toggle-group-scroll"
      className={cn(
        "flex w-fit max-w-full min-w-0 scroll-px-8 [scrollbar-width:none] items-center overflow-x-auto overflow-y-hidden pointer-coarse:min-h-11 [&::-webkit-scrollbar]:hidden",
        fill && "w-full",
        edge.className,
      )}
    >
      {children}
    </div>
  )
}

/**
 * A row of toggles. Joined (`variant="outline"`, no spacing) it is the
 * segmented control: a capsule track, and the chosen segment on a lighter fill
 * with no outline, which slides to the segment chosen next (`useChosenFace`).
 * `Segments` is the one single-choice caller. Where several may be on at once
 * each chosen segment draws its own fill.
 *
 * Inside a `Field` the group is named by the field's label — a group is not a
 * control a `for` can point at — and described by its hint and error, unless
 * the caller named it.
 */
function ToggleGroup({
  className,
  variant,
  size,
  spacing = 0,
  scrollable = false,
  children,
  ref,
  ...rest
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  VariantProps<typeof toggleVariants> & {
    spacing?: number
    /** Keep a long range of presets on one line in a narrow header. */
    scrollable?: boolean | "fill"
  }) {
  const field = useField()
  const named = Boolean(rest["aria-label"] || rest["aria-labelledby"])
  const describedBy =
    [rest["aria-describedby"], field?.describedBy].filter(Boolean).join(" ") || undefined
  const props = field
    ? {
        ...rest,
        "aria-labelledby": named ? rest["aria-labelledby"] : field.labelId,
        "aria-describedby": describedBy,
        "aria-invalid": rest["aria-invalid"] ?? (field.invalid || undefined),
      }
    : rest

  const segmented = variant === "outline" && spacing === 0
  const single = rest.type === "single"
  const root = React.useRef<HTMLDivElement | null>(null)
  // A remembered choice can be off screen after rotation. Clear the edge
  // fade without scrolling the page to a chart below the fold.
  const keepInView = React.useCallback((on: HTMLElement) => {
    const el = root.current
    const viewport = el?.parentElement
    if (!el || !viewport || viewport.scrollWidth <= viewport.clientWidth) return
    // The fade is kept clear on both sides, as far as the viewport has the
    // room: a choice nearly as wide as it is stands in the middle.
    const room = Math.max(
      0,
      Math.min(
        parseFloat(getComputedStyle(viewport).scrollPaddingLeft),
        (viewport.clientWidth - on.offsetWidth) / 2,
      ),
    )
    const left = el.clientLeft + on.offsetLeft
    const right = left + on.offsetWidth
    if (left < viewport.scrollLeft + room) viewport.scrollLeft = left - room
    else if (right > viewport.scrollLeft + viewport.clientWidth - room)
      viewport.scrollLeft = right + room - viewport.clientWidth
  }, [])
  const face = useChosenFace(root, "[data-slot=toggle-group-item][data-state=on]", {
    on: segmented && single,
    slot: "toggle-group-face",
    onMeasure: scrollable ? keepInView : undefined,
  })

  const setRef = (node: HTMLDivElement | null) => {
    root.current = node
    if (typeof ref === "function") ref(node)
    else if (ref) ref.current = node
  }

  const group = (
    <ToggleGroupPrimitive.Root
      ref={setRef}
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      style={{ "--gap": spacing } as React.CSSProperties}
      className={cn(
        "group/toggle-group flex w-fit items-center",
        segmented
          ? `${trackClasses} isolate max-w-full items-stretch gap-0.5 border border-transparent p-0.75 aria-invalid:border-destructive`
          : "gap-[--spacing(var(--gap))]",
        scrollable && "w-max max-w-none shrink-0",
        className,
      )}
      {...props}
    >
      {face}
      <ToggleGroupContext.Provider value={{ variant, size, spacing, segmented }}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  )
  return scrollable ? (
    <SegmentViewport fill={scrollable === "fill"}>{group}</SegmentViewport>
  ) : (
    group
  )
}

// Forced colours (Windows High Contrast) repaint every fill as the page and
// every ink as the text's, so the chosen segment read as any other. There it
// takes the system's own selection, Highlight under HighlightText, kept from
// that repaint, as the chosen tab does (`components/tabs.tsx`): its own face
// until the sliding one is measured, then the face's, which is Highlight too.
// A preset's ring sits outside the face. A segment's is inset, where a
// Highlight ring would disappear against the selection.
const CHOSEN_FORCED =
  "data-[state=on]:forced-colors:bg-[Highlight] data-[state=on]:forced-colors:text-[HighlightText] data-[state=on]:forced-colors:forced-color-adjust-none"
const SEGMENT_FORCED = `${CHOSEN_FORCED} data-[state=on]:forced-colors:[--ring:HighlightText]`

function ToggleGroupItem({
  className,
  children,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> & VariantProps<typeof toggleVariants>) {
  const context = React.useContext(ToggleGroupContext)
  const itemSize = context.size || size || "default"

  if (context.segmented) {
    return (
      <ToggleGroupPrimitive.Item
        data-slot="toggle-group-item"
        data-variant="outline"
        data-size={itemSize}
        className={cn(
          // The ring is inset: the track is only 4px deep around a segment.
          "relative inline-flex min-w-0 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-body font-medium whitespace-nowrap text-muted-foreground focus-ring-inset transition-colors",
          "hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=on]:text-foreground",
          "data-[state=on]:bg-chosen [[data-slot$=-face]~&]:data-[state=on]:bg-transparent",
          SEGMENT_FORCED,
          "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          hitAreaClasses,
          "pointer-coarse:min-w-11",
          SEGMENT_SIZE[itemSize],
          className,
        )}
        {...props}
      >
        {children}
      </ToggleGroupPrimitive.Item>
    )
  }

  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={context.variant || variant}
      data-size={itemSize}
      data-spacing={context.spacing}
      className={cn(
        toggleVariants({
          variant: context.variant || variant,
          size: itemSize,
        }),
        "w-auto min-w-0 shrink-0 px-3 focus:z-raised focus-visible:z-raised",
        CHOSEN_FORCED,
        "data-[state=on]:forced-colors:[--ring:Highlight]",
        className,
      )}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Item>
  )
}

export { ToggleGroup, ToggleGroupItem }
