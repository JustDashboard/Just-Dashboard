"use client"

import { createContext, useContext, useCallback, useLayoutEffect, useRef, useState } from "react"
import Link from "@/components/link"
import { Slot, Tabs as TabsPrimitive } from "radix-ui"
import { cn } from "@/lib/utils"
import { NAVIGATION_HELD } from "@/lib/link-guard"
import { ChipCount } from "@/components/chips"
import { StatusDot, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { trackClasses, useChosenFace } from "@/components/ui/chosen-face"
import { PageViewContext, usePageViewLayout } from "@/components/page-views"
import { ChevronDown, Fullscreen, FullscreenClose } from "@/components/icons"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { LoneView, Tabs } from "@/components/ui/tabs"

/**
 * One interaction language for every switcher in the product.
 *
 * The problem this fixes is small and everywhere: selection and keyboard focus
 * were drawn the same way. A filter chip that is *active* and one that merely
 * has the caret on it both got the accent outline, so a keyboard user could not
 * tell which filters were applied, and a mouse user tabbing away found the
 * selection had apparently moved.
 *
 * The three states are given three different mechanisms, which is the only way
 * they stay distinguishable:
 *
 *   selected — a lighter fill and foreground text. A property of the data.
 *   hover    — a faint background. A property of the pointer.
 *   focus    — a ring, drawn outside the control. A property of the keyboard.
 *
 * A control can be all three at once and still be readable, which is the test.
 *
 * Views belong to one resource. PageViewLinks keeps a view with its own
 * route a native link, including opening it in another window.
 */

// A view is a capsule, and a strip of them stands in one capsule track, the
// segmented control's shape at a page's size. The chosen fill is one element
// that slides (`useChosenFace`); each tab has the same fill of its own for a
// control outside a strip and for the paint before the first measure. No
// underline: a blue strip under the chosen word is a colour bar, the mark this
// product draws nowhere else.
//
// The fill sits 4px in from every side of the tab: a transparent 4px border
// with the fill clipped inside it. The tab keeps its strip's height (40px, 36
// in a pane, 44 under a finger) as its press box, and the inset ring lands in
// that border, 2px clear of the fill, where a scroller cannot clip it. Forced
// colours would paint the transparent border in the text's colour, so there it
// is the page's own colour (Canvas): the gap stays a gap, and the ring still
// lands in it.
const TAB_BASE = cn(
  "relative inline-flex shrink-0 items-center gap-1.5 px-2 text-body font-medium whitespace-nowrap focus-ring-inset transition-colors",
  "rounded-full border-4 border-transparent bg-clip-padding forced-colors:border-[Canvas]",
)

// Forced colours (Windows High Contrast) repaint every fill as the page behind
// it and every ink as the text's, so the chosen face vanished and the chosen
// tab read as any other. There it takes the system's own selection, Highlight
// under HighlightText, kept from that repaint (`forced-color-adjust`, which
// would otherwise also lay a Canvas plate behind the HighlightText). Kept from
// the repaint, the ring would be the product's blue, so it is Highlight as
// every focused control's is there (`--ring`, which `focus-ring-inset` draws
// in). It stays an outline in the Canvas gap, so selection is a face and focus
// a line round it: two marks, as in normal colours. Only under forced colours:
// normal colours keep the fill with no outline. Whole class names, twice:
// Tailwind reads the source.
const CHOSEN_FORCED =
  "forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none forced-colors:[--ring:Highlight]"
const ACTIVE_FORCED =
  "data-[state=active]:forced-colors:bg-[Highlight] data-[state=active]:forced-colors:text-[HighlightText] data-[state=active]:forced-colors:forced-color-adjust-none data-[state=active]:forced-colors:[--ring:Highlight]"

/** A link or a specialised control whose parent owns its keyboard model. */
export function ViewControl({
  selected,
  children,
  size = "md",
  className,
}: {
  selected: boolean
  children: React.ReactElement
  size?: keyof typeof HEIGHT
  className?: string
}) {
  return (
    <Slot.Root
      className={cn(
        TAB_BASE,
        HEIGHT[size],
        selected
          ? cn(
              "bg-chosen text-foreground [--count-ink:currentColor] [[data-slot$=-face]~&]:bg-transparent",
              CHOSEN_FORCED,
            )
          : "text-muted-foreground hover:bg-track hover:text-foreground",
        className,
      )}
    >
      {children}
    </Slot.Root>
  )
}

// Keyed on Radix's own state, so a strip that stands inside a caller's `Tabs`
// is drawn right without being told which tab is chosen.
const TRIGGER = cn(
  TAB_BASE,
  "data-[state=active]:bg-chosen data-[state=active]:text-foreground data-[state=active]:[--count-ink:currentColor]",
  "[[data-slot$=-face]~&]:data-[state=active]:bg-transparent",
  ACTIVE_FORCED,
  "data-[state=inactive]:text-muted-foreground data-[state=inactive]:hover:bg-track data-[state=inactive]:hover:text-foreground",
  "disabled:pointer-events-none disabled:text-faint",
)

const HEIGHT = { md: "h-10", sm: "h-9", lg: "h-11" } as const

// A horizontal scroller would clip a hit-area outside the button. Let these
// strips grow, while standalone controls still fit their own toolbars.
// Honour a pane with a fixed height rather than scroll its tabs vertically;
// the choices may fill the track's 2px of padding on both sides as well.
const STRIP_TARGET =
  "-my-0.5 first-of-type:-ml-0.5 last-of-type:-mr-0.5 pointer-coarse:h-11 pointer-coarse:max-h-[calc(100%+0.25rem)] pointer-coarse:min-w-11"

// A strip fills the bar it stands in, so its track is painted 2px short of it
// and never touches the bar's lines. The choices reach back over that gap, and
// all of the strip's height can still be pressed. Sideways the box stands 2px
// out of its column, so that the track itself starts and ends on the column's edge.
const STRIP_TRACK = `${trackClasses} -mx-0.5 bg-clip-content p-0.5`

/** One view in the strip. */
export type TabView<T extends string> = {
  key: T
  label: React.ReactNode
  /** Beside the label; nothing at zero, so an empty view does not shout "0". */
  count?: number
  /**
   * A count the page reads after it draws the strip: the figures its room
   * holds, from the first paint. The room stands empty while the count is
   * undefined (still being read) or 0, and the count is drawn in it once
   * known, so the tabs after it do not move when it lands or changes within
   * that many figures (D11). Left out, the count takes its room only once it
   * is drawn, as before.
   */
  countRoom?: keyof typeof COUNT_ROOM
  /** A mark that something in the view wants a look: an unsaved edit, a failure. */
  dot?: { tone: DotTone; label: string }
  disabled?: boolean
}

// A held count's room in figures: `ch` is the width of a figure in the
// count's own tabular face. Whole class names: Tailwind reads the source.
const COUNT_ROOM = { 1: "min-w-[1ch]", 2: "min-w-[2ch]", 3: "min-w-[3ch]" } as const
// Half of that room and of the gap before it (`TAB_BASE`'s).
const HALF_ROOM = {
  1: "w-[calc((1ch+0.375rem)/2)]",
  2: "w-[calc((2ch+0.375rem)/2)]",
  3: "w-[calc((3ch+0.375rem)/2)]",
} as const

/**
 * A view's count: drawn in its held room when it has one, otherwise only
 * above 0. An empty room has no text, so a screen reader hears the label
 * alone. Once the count is known to be 0 the room stands half on either side
 * of the label: the tab keeps its width and the label its middle.
 */
function ViewCount({ count, room }: { count?: number; room?: keyof typeof COUNT_ROOM }) {
  const shown = count !== undefined && count > 0
  if (room === undefined) return shown ? <ChipCount>{count}</ChipCount> : null
  if (count === 0)
    return (
      <>
        <ChipCount className={cn("order-first -mr-1.5", HALF_ROOM[room])}>{null}</ChipCount>
        <ChipCount className={cn("-ml-1.5", HALF_ROOM[room])}>{null}</ChipCount>
      </>
    )
  return <ChipCount className={COUNT_ROOM[room]}>{shown ? count : null}</ChipCount>
}

type Fade = "none" | "start" | "end" | "both"

// A shade where the strip runs on past the edge, so a cut tab reads as more
// rather than as a word cut short ('Stora', 'U'). Whole class names: Tailwind
// reads the source.
const FADE: Record<Fade, string | undefined> = {
  none: undefined,
  end: "[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)]",
  start: "[mask-image:linear-gradient(to_left,black_calc(100%-2rem),transparent)]",
  both: "[mask-image:linear-gradient(to_right,transparent,black_2rem,black_calc(100%-2rem),transparent)]",
}

// The room kept clear of the shade when the chosen tab is scrolled to, so it
// lands in full ink rather than under the fade.
const FADE_ROOM = 32

function fadeOf(node: HTMLElement): Fade {
  const before = node.scrollLeft > 1
  const after = node.scrollLeft + node.clientWidth < node.scrollWidth - 1
  return before && after ? "both" : before ? "start" : after ? "end" : "none"
}

/** Scrolls the strip sideways only: a strip below the fold must not move the page. */
function reveal(list: HTMLElement, tab: HTMLElement) {
  if (list.scrollWidth <= list.clientWidth) return
  const box = list.getBoundingClientRect()
  const at = tab.getBoundingClientRect()
  if (at.left < box.left + FADE_ROOM) list.scrollLeft -= box.left + FADE_ROOM - at.left
  else if (at.right > box.right - FADE_ROOM) list.scrollLeft += at.right - (box.right - FADE_ROOM)
}

/**
 * The same shade for a strip that is not a tab list but scrolls sideways
 * with its scrollbar hidden — the terminal's control keys: the edge it runs
 * on past fades, so a mouse with no sideways wheel still sees there is more,
 * and a press reached by Tab is brought clear of the shade.
 */
export function useEdgeFade<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [fade, setFade] = useState<Fade>("none")
  const measure = useCallback(() => {
    const node = ref.current
    if (node) setFade(fadeOf(node))
  }, [])
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    measure()
    const resized = new ResizeObserver(measure)
    resized.observe(node)
    // Presses the page adds later lengthen it without changing its box.
    const grown = new MutationObserver(measure)
    grown.observe(node, { childList: true, subtree: true })
    return () => {
      resized.disconnect()
      grown.disconnect()
    }
  }, [measure])
  const onFocus = useCallback(
    (event: React.FocusEvent<T>) => {
      const node = ref.current
      if (!node || !(event.target instanceof HTMLElement) || event.target === node) return
      reveal(node, event.target)
      measure()
    },
    [measure],
  )
  return { ref, onScroll: measure, onFocus, className: FADE[fade] }
}

/** With no preference (including existing accounts), every tab stays in place. */
export const CompactViews = createContext(false)

type StripProps<T extends string> = {
  /** Main views when the page has a better choice than its first four. */
  primary?: readonly T[]
  /** The strip's accessible name: "Views of nginx.service". */
  label: string
  views: TabView<T>[]
  /** The view on screen; the strip scrolls it into view when it changes. */
  value: T
  /** `md` is a page's strip (40px); `sm` a pane's or a workbench's (36px). */
  size?: keyof typeof HEIGHT
  /** The labels are names a machine wrote: units, keys, files. */
  mono?: boolean
  /** Hold the strip at the top of the scroller it is in. */
  sticky?: boolean
  /** Controls at the strip's right end, outside the tab list: a search, a verb. */
  trailing?: React.ReactNode
  className?: string
}

type ViewLink<T extends string> = { key: T; label: string; href: string }

/** Separate routes share the same placement and picker as in-page panels. */
export function PageViewLinks<T extends string>({
  label,
  links,
  value,
  children,
  replace,
  className,
  panelClassName,
  hideControls,
}: {
  label: string
  links: ViewLink<T>[]
  value: T
  children: React.ReactNode
  replace?: boolean
  className?: string
  panelClassName?: string
  hideControls?: boolean
}) {
  const { frame, layout, className: placement } = usePageViewLayout()
  return (
    <div ref={frame} data-page-views="links" className={cn(placement, className)}>
      {!hideControls && (
        <PageViewContext.Provider value={layout}>
          <PageViewControls
            label={label}
            value={value}
            views={links}
            links={links}
            replace={replace}
          />
        </PageViewContext.Provider>
      )}
      <div data-slot="page-view-panel" className={cn("min-h-0 min-w-0 flex-1", panelClassName)}>
        {children}
      </div>
    </div>
  )
}

const CURRENT_VIEW = ":is([aria-selected=true], [aria-current=page])"

/** Flat inside the sheet. Only the view chooser changes presentation on resize.
 * Keeping the panel siblings mounted protects editors, streams and dirty forms. */
function PageViewControls<T extends string>({
  label,
  views,
  value,
  mono,
  trailing,
  primary,
  links,
  replace,
  className,
}: StripProps<T> & { links?: ViewLink<T>[]; replace?: boolean }) {
  const layout = useContext(PageViewContext)!
  const fewer = useContext(CompactViews)
  const [expanded, setExpanded] = useState(false)
  const [open, setOpen] = useState(false)
  const list = useRef<HTMLElement>(null)
  // In a menu the current view is a row of that menu, not a track's segment.
  const face = useChosenFace(list, CURRENT_VIEW, { on: !layout.compact, className: "rounded-lg" })
  const chooserFocused = useRef(false)
  const current = views.find((view) => view.key === value)
  const { compact, workbench, pickerId, focused, setFocused } = layout
  // Widening the sheet dismisses an open picker. If the sheet narrows again,
  // the new trigger should wait for a press.
  if (!compact && open) setOpen(false)
  useLayoutEffect(() => {
    if (!open || !links) return
    const close = () => setOpen(false)
    window.addEventListener(NAVIGATION_HELD, close)
    return () => window.removeEventListener(NAVIGATION_HELD, close)
  }, [open, links])
  // A picker already costs one press. Always give it every available view.
  const main =
    !links && !compact && fewer && views.length > 5
      ? views.filter(
          (v, i) => v.key === value || v.dot || (primary ? primary.includes(v.key) : i < 4),
        )
      : views
  const shown = expanded ? views : main

  // Replacing the focused chooser drops focus on the body. The panel, including
  // any field the reader is editing, stays mounted and keeps its own focus.
  useLayoutEffect(() => {
    if (!chooserFocused.current || document.activeElement !== document.body) return
    const target = compact
      ? document.getElementById(pickerId)
      : list.current?.querySelector<HTMLElement>(CURRENT_VIEW)
    target?.focus({ preventScroll: true })
  }, [compact, pickerId])

  useLayoutEffect(() => {
    const node = list.current
    const active = node?.querySelector<HTMLElement>(CURRENT_VIEW)
    if (!node || !active) return
    const delta = active.getBoundingClientRect().top - node.getBoundingClientRect().top
    if (delta < 0) node.scrollTop += delta
    else if (delta + active.offsetHeight > node.clientHeight)
      node.scrollTop += delta + active.offsetHeight - node.clientHeight
  }, [compact, value, shown.length])

  const listProps = {
    ref: (node: HTMLElement | null) => {
      list.current = node
    },
    "data-slot": "page-view-list",
    "aria-label": label,
    className: "relative flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain",
  }
  const itemClass = cn(
    "min-h-9 w-full justify-start border-0 px-3 py-1.5 text-left whitespace-normal pointer-coarse:min-h-11",
    // Down a page's side these are rows, as the sidebar's are, and take the
    // sidebar's corner. A capsule is for choices side by side in a track.
    compact ? "min-h-11 rounded-concentric" : "rounded-lg",
    mono && "font-id",
  )
  const choices = links ? (
    <nav {...listProps}>
      {face}
      {links.map((view) => (
        <ViewControl
          key={view.key}
          selected={view.key === value}
          className={cn("h-auto", itemClass)}
        >
          <Link
            href={view.href}
            replace={replace}
            aria-current={view.key === value ? "page" : undefined}
            onClick={() => setOpen(false)}
          >
            {view.label}
          </Link>
        </ViewControl>
      ))}
    </nav>
  ) : (
    <TabsPrimitive.List {...listProps}>
      {face}
      {shown.map((view) => (
        <TabsPrimitive.Trigger
          key={view.key}
          value={view.key}
          disabled={view.disabled}
          // Some pages mount only the selected panel. Keep Radix's ID for that one.
          {...(view.key !== value && { "aria-controls": undefined })}
          onMouseDown={(event) => {
            // Radix normally switches here. A draft question opened on
            // mousedown can intercept the click that dismisses the picker.
            if (compact && layout.choose) event.preventDefault()
          }}
          onClick={(event) => {
            if (event.detail > 0 && event.ctrlKey) return
            setOpen(false)
            // The wide rail already acted on mousedown, except when an
            // assistive control sends a click without a pointer event.
            if ((compact || event.detail === 0) && view.key !== value) layout.choose?.(view.key)
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return
            if (layout.choose) {
              // Handle the key once, before the browser synthesises a click.
              event.preventDefault()
              if (view.key !== value) layout.choose(view.key)
            }
            setOpen(false)
          }}
          className={cn(TRIGGER, itemClass)}
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{view.label}</span>
          <ViewCount count={view.count} room={view.countRoom} />
          {view.dot && (
            <span title={view.dot.label} className="flex items-center">
              <StatusDot tone={view.dot.tone} />
              <span className="sr-only">, {view.dot.label}</span>
            </span>
          )}
        </TabsPrimitive.Trigger>
      ))}
    </TabsPrimitive.List>
  )
  return (
    <div
      data-slot="page-view-controls"
      onFocusCapture={() => {
        chooserFocused.current = true
      }}
      onBlurCapture={() => {
        chooserFocused.current = false
      }}
      className={cn(
        "flex shrink-0 gap-2",
        compact
          ? "h-11 min-w-0 items-center"
          : "sticky top-0 z-raised max-h-[min(100%,calc(100svh-10rem))] w-44 flex-col self-start xl:in-[[data-detail-scroll]]:max-h-[100cqh]",
        // At large text sizes give the name the prefix's space, even when
        // this is the only picker. A companion picker can take another row.
        compact && !workbench && "@container/view-controls",
        compact && !workbench && !trailing && "max-h-[56px]",
        compact && !workbench && trailing && "h-auto min-h-11 flex-wrap",
        workbench && "h-10",
        workbench && className,
      )}
    >
      {compact ? (
        <Popover phoneTitle={label} open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              id={pickerId}
              data-slot="page-view-picker"
              className={cn(
                "h-11 min-w-0 shrink justify-start px-3 [--count-ink:currentColor]",
                !workbench &&
                  "max-h-[56px] @max-2xs/view-controls:gap-1 @max-2xs/view-controls:px-1.5! @max-2xs/view-controls:py-1",
                workbench && "hit-area h-9 px-2",
              )}
            >
              <span className="text-muted-foreground @max-3xs/view-controls:sr-only">View:</span>
              <span className="truncate">{current?.label ?? label}</span>
              <ViewCount count={current?.count} room={current?.countRoom} />
              {current?.dot && (
                <>
                  <StatusDot tone={current.dot.tone} />
                  <span className="sr-only">{current.dot.label}</span>
                </>
              )}
              <ChevronDown aria-hidden className="ml-auto size-4 text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            data-slot="page-view-menu"
            align="start"
            aria-label={label}
            className="flex w-64 flex-col p-1.5 concentric-1.5 phone-screen:px-3 phone-screen:py-2"
            onOpenAutoFocus={(event) => {
              const active = list.current?.querySelector<HTMLElement>(CURRENT_VIEW)
              if (active) {
                event.preventDefault()
                active.focus()
              }
            }}
          >
            {choices}
          </PopoverContent>
        </Popover>
      ) : (
        choices
      )}
      {main.length < views.length && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          className="self-start"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Fewer tabs" : "More tabs"}
        </Button>
      )}
      {trailing}
      {setFocused && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={focused}
          className={cn(
            "text-muted-foreground",
            compact
              ? "ml-auto @max-2xs/view-controls:size-[48px] @max-2xs/view-controls:gap-0 @max-2xs/view-controls:px-0!"
              : "mt-2 justify-start px-3",
          )}
          onClick={() => setFocused(!focused)}
        >
          {focused ? <FullscreenClose aria-hidden /> : <Fullscreen aria-hidden />}
          <span className="@max-2xs/view-controls:sr-only">{focused ? "Exit focus" : "Focus"}</span>
        </Button>
      )}
    </div>
  )
}

/**
 * The strip of a page's views, standing inside a `Tabs` the caller holds
 * (`ui/tabs`), whose `TabsContent` are the panels. `ViewTabs` with
 * `onValueChange` holds the `Tabs` itself.
 */
export function ViewTabList<T extends string>(props: StripProps<T>) {
  const page = useContext(PageViewContext)
  if (page) return <PageViewControls {...props} />
  return <HorizontalViews {...props} />
}

function HorizontalViews<T extends string>({
  primary,
  label,
  views,
  value,
  size = "md",
  mono,
  sticky,
  trailing,
  className,
}: StripProps<T>) {
  const compact = useContext(CompactViews)
  const [expanded, setExpanded] = useState(false)
  // Keep deep links, remembered views, unsaved edits and failures in sight.
  // A pane's own small strip and any short list need no extra control.
  const main =
    compact && size === "md" && views.length > 5
      ? views.filter(
          (view, i) =>
            view.key === value || view.dot || (primary ? primary.includes(view.key) : i < 4),
        )
      : views
  const shown = expanded ? views : main
  const list = useRef<HTMLDivElement>(null)
  const face = useChosenFace(list, "[data-state=active]")
  const [fade, setFade] = useState<Fade>("none")

  const measure = useCallback(() => {
    const node = list.current
    if (node) setFade(fadeOf(node))
  }, [])

  // Whether the strip overflows changes with the window, the labels and the
  // counts, so it is measured whenever the strip changes size.
  useLayoutEffect(() => {
    const node = list.current
    if (!node) return
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    for (const child of node.children) observer.observe(child)
    return () => observer.disconnect()
  }, [measure, shown.length])

  // The chosen tab is brought into view at mount and on every change: a
  // `?tab=` link to the fifth view opened with it off the screen.
  useLayoutEffect(() => {
    const node = list.current
    const tab = node?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')
    if (node && tab) {
      reveal(node, tab)
      setFade(fadeOf(node))
    }
  }, [value, shown.length])

  return (
    <div
      data-slot="view-tabs"
      className={cn(
        "flex min-w-0 shrink-0 items-stretch",
        sticky && "sticky top-0 z-sticky [background-color:var(--panel-ground,var(--background))]",
        className,
      )}
    >
      <TabsPrimitive.List
        ref={list}
        aria-label={label}
        onScroll={measure}
        className={cn(
          "flex min-w-0 [scrollbar-width:none] overflow-x-auto [&::-webkit-scrollbar]:hidden",
          STRIP_TRACK,
          FADE[fade],
        )}
      >
        {face}
        {shown.map((view) => (
          <TabsPrimitive.Trigger
            key={view.key}
            value={view.key}
            disabled={view.disabled}
            className={cn(TRIGGER, HEIGHT[size], STRIP_TARGET, mono && "font-id")}
          >
            {view.label}
            <ViewCount count={view.count} room={view.countRoom} />
            {view.dot && (
              <span title={view.dot.label} className="flex items-center">
                <StatusDot tone={view.dot.tone} />
                <span className="sr-only">, {view.dot.label}</span>
              </span>
            )}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {main.length < views.length && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          className="ml-1 self-center"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Fewer tabs" : "More tabs"}
        </Button>
      )}
      {trailing && (
        <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-2">{trailing}</div>
      )}
    </div>
  )
}

type ModeProps<T extends string> = Pick<
  StripProps<T>,
  "label" | "views" | "value" | "size" | "className"
> & {
  mode: "buttons" | "navigation"
  onValueChange: (value: T) => void
}

// Mode switches change the tools in place, without a corresponding tab panel.
// Keep each button in the tab order and expose the active mode as pressed.
function ModeStrip<T extends string>({
  mode,
  label,
  views,
  value,
  onValueChange,
  size,
  className,
}: ModeProps<T>) {
  // Phone layouts replace the navigation landmark with their bottom bar.
  const Strip = mode === "navigation" ? "nav" : "div"
  const edge = useEdgeFade<HTMLDivElement>()
  const { ref, onScroll } = edge
  const face = useChosenFace(ref, "[aria-pressed=true]")
  useLayoutEffect(() => {
    const row = ref.current
    const active = row?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (row && active) {
      reveal(row, active)
      onScroll()
    }
  }, [value, ref, onScroll])
  return (
    <Strip
      role={mode === "buttons" ? "group" : undefined}
      aria-label={label}
      className={cn("flex min-w-0 pointer-coarse:min-h-11", className)}
    >
      <div
        {...edge}
        className={cn(
          "flex min-w-0 [scrollbar-width:none] overflow-x-auto [&::-webkit-scrollbar]:hidden",
          STRIP_TRACK,
          edge.className,
        )}
      >
        {face}
        {views.map((view) => (
          <ViewControl
            key={view.key}
            selected={value === view.key}
            size={size}
            className={STRIP_TARGET}
          >
            <button
              type="button"
              disabled={view.disabled}
              aria-pressed={value === view.key}
              onClick={() => onValueChange(view.key)}
              className="disabled:pointer-events-none disabled:opacity-40"
            >
              {view.label}
              <ViewCount count={view.count} room={view.countRoom} />
            </button>
          </ViewControl>
        ))}
      </div>
    </Strip>
  )
}

/**
 * The strip of a page's views, with real tab semantics: Radix Tabs,
 * so the arrow keys move along it, Home and End reach its ends, and each tab
 * names the panel it shows.
 *
 * Given `onValueChange` it holds the `Tabs` and its `children` are the panels
 * (`TabsContent` from `ui/tabs`); without, it is the strip alone and stands
 * inside the caller's `Tabs`. Pair it with `useViewTab` to keep the view in
 * the address.
 *
 * The strip scrolls sideways when the views do not fit, shades the edge they
 * run under, and brings the chosen tab into view. A strip that changes route
 * is links, not tabs; a closable, renamable strip is the editor's `TabStrip`.
 */
export function ViewTabs<T extends string>(
  props:
    | ModeProps<T>
    | (StripProps<T> & {
        /** The panels, when the strip holds the `Tabs`. */
        children?: React.ReactNode
        /** The `Tabs` it holds: its place in the page's layout. */
        rootClassName?: string
      } & (
          | {
              pageViews?: boolean | "focus" | "workbench"
              onValueChange: (value: T) => void
              /**
               * Draw no strip when there is one view or none: one tab is a title, not
               * a choice. The panel is then a plain box rather than a tab panel with
               * no tab, so it needs the panels in hand, which only the `Tabs` this
               * holds has.
               */
              hideWhenSingle?: boolean
            }
          | { onValueChange?: undefined; hideWhenSingle?: never; pageViews?: never }
        )),
) {
  if ("mode" in props) return <ModeStrip {...props} />
  const { onValueChange, hideWhenSingle, children, rootClassName, pageViews, ...strip } = props
  if (!onValueChange) return <ViewTabList {...strip} />
  const lone = Boolean(hideWhenSingle) && strip.views.length < 2
  return (
    <Tabs
      pageViews={!lone && pageViews}
      value={strip.value}
      onValueChange={(next) => onValueChange(next as T)}
      className={cn("flex min-w-0 flex-col gap-0", rootClassName)}
    >
      {!lone && <ViewTabList {...strip} />}
      <LoneView.Provider value={lone}>{children}</LoneView.Provider>
    </Tabs>
  )
}
