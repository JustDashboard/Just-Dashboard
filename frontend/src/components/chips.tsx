import { cn } from "@/lib/utils"

/**
 * A filter chip: which subset of the rows is shown.
 *
 * Squared rather than fully rounded, because a pill is the shape this product
 * reserves for nothing at all — see `components/tag.tsx`.
 *
 * Chosen, it trades its line for the chosen fill (`bg-chosen`) and the
 * foreground ink: the face a chosen segment has, so a row of filters and a
 * segmented control beside it agree on what "chosen" looks like. It used to
 * be a primary tint, the one thing on the page reserved for a *command*, and
 * then the accent ground under the strong line, which was louder than the
 * filter it marked (Just Hub dropped that line on 24 Nov 2026, and so did
 * this on the 25th).
 *
 * At rest it has an edge, the outline every other control in the row has. A
 * chip that was bare text until it was chosen sat in the log pane's filter row
 * beside bordered fields and buttons, and read as a caption: "Errors 238" was
 * a word with a number, not a thing to press. So a row of them reads chosen
 * against unchosen at a glance: a line round the ones you could pick, a soft
 * face on the one you did.
 *
 * It is drawn 28px tall at every pointer, so a row of filters keeps its
 * proportions, and presses as 44px under a finger (`hit-area`).
 */
// Forced colours (Windows High Contrast) repaint every fill as the page and
// every ink as the text's, so the chosen chip read as any other. There it
// takes the system's own selection, Highlight under HighlightText, kept from
// that repaint, as the chosen tab does (`components/tabs.tsx`). Its ring is
// drawn outside it, on the page, so it is Highlight as every focused
// control's is there. Normal colours keep the face with no outline.
const CHOSEN_FORCED =
  "forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none forced-colors:[--ring:Highlight]"

export function FilterChip({
  selected,
  className,
  ...props
}: React.ComponentProps<"button"> & { selected?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-selected={selected || undefined}
      className={cn(
        "hit-area inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-hint font-medium whitespace-nowrap transition-colors duration-fast",
        // Short labels such as All and 1h need a whole slot, including outside a strip.
        "focus-ring pointer-coarse:min-w-11 pointer-coarse:justify-center",
        selected
          ? // A count inside the chosen chip takes the label's ink.
            cn(
              "border-transparent bg-chosen text-foreground [--count-ink:currentColor]",
              CHOSEN_FORCED,
            )
          : "border-input text-muted-foreground hover:border-border-strong hover:bg-row-hover hover:text-foreground",
        className,
      )}
      {...props}
    />
  )
}

// How far the strip reaches past its box on a phone: the page's own inset, so
// the chip cut at the edge is cut by the screen. `--page-inset` is the page's
// gutter; until the page names it, the 20px Page draws below `md`.
// `--strip-edge` names it, so the first and last chips' press boxes can reach
// into it under a finger (globals.css); a caller that bleeds by another amount
// names that instead of its own margin and padding, and one that pads its own
// ends (`bleed={false}` in a bar) names the padding. Scroll to the same inset
// so a focused chip's press box clears the edge even at fractional widths.
const BLEED =
  "max-sm:[--strip-edge:var(--page-inset,1.25rem)] max-sm:-mx-[var(--strip-edge)] max-sm:px-[var(--strip-edge)]"

/**
 * A run of `FilterChip`s.
 *
 * On a phone the run scrolls sideways instead of wrapping: wrapped, a strip of
 * five chips broke into ragged lines with "Pending changes" alone on the last,
 * and three lines of filters pushed the list they filter down a screen. It
 * bleeds to the edges of the page's gutter so the chip cut off at the edge is
 * the affordance, with no scrollbar to eat the strip's height. From `sm` it
 * wraps as a row of chips always has.
 *
 * The bleed is sideways only. It used to step out above and below too, for
 * room to draw the focus ring the scroller would clip, and the negative margin
 * that took replaced the gap of the stack the strip stood in: the certificate
 * sources sat flush on the first certificate. The ring is drawn inside the chip
 * on a phone instead.
 *
 * It scrolls sideways only. A scroller that scrolls one way scrolls the other
 * too unless told not to, and under a finger a chip's 44px press box
 * (`hit-area`) reaches 8px past its 28px face: the strip moved up and down
 * under a thumb that swiped it along. The strip clipped that reach and still
 * held the part below as content, 36px of scroller showing 28, so a focused
 * chip scrolled into view could lift its row by 8px, and a chip pressed only
 * as its face. Under a finger the strip makes the room itself, and lets a
 * swipe start anywhere on its line (`[data-chip-strip]` in globals.css): the
 * same 28px in the layout, 44px for every press box, and a chip's face over
 * every neighbour's press box. It sets its own position, vertical padding and
 * top margin there, so a strip that wants space around it, or to stick or
 * hide, stands in a box that does.
 *
 * Its chips stand 6px apart horizontally. Wrapped lines need 16px between
 * the faces under a finger so the 44px targets meet at their edges.
 * A caller that spaces the chips wider sets
 * `--strip-gap`, which is what a finger's press boxes reach across, rather
 * than a `gap-x-*` of its own.
 *
 * `bleed={false}` keeps the strip in its box, for a strip inside a form, a
 * dialog or a pane, which has no page gutter to reach into.
 *
 * `oneLine` keeps it one scrolling line from `sm` up too, for a strip in a
 * bar beside other controls (a log's lens, a statement list, the request
 * log).
 */
export function ChipStrip({
  bleed = true,
  oneLine = false,
  className,
  ...props
}: React.ComponentProps<"div"> & { bleed?: boolean; oneLine?: boolean }) {
  return (
    <div
      data-chip-strip=""
      role={props["aria-label"] || props["aria-labelledby"] ? "group" : undefined}
      className={cn(
        "flex min-w-0 scroll-px-(--strip-edge) [scrollbar-width:none] items-center gap-x-(--strip-gap) gap-y-1.5 overflow-x-auto overflow-y-hidden [--strip-gap:0.375rem] [&::-webkit-scrollbar]:hidden",
        "max-sm:[&_:focus-visible]:outline-offset-[-2px]",
        bleed && BLEED,
        oneLine ? "sm:flex-nowrap sm:overflow-x-auto" : "sm:flex-wrap sm:overflow-visible",
        className,
      )}
      {...props}
    />
  )
}

/**
 * A count beside a chip's or a tab's label, in the faint ink, and the label's
 * own ink inside a chosen chip or tab (they set `--count-ink`) — so the number
 * never competes with the word. Plain tabular text rather than a second small
 * container, because a chip with a chip inside it is exactly the stacking this
 * pass removed. It used to be faded with opacity, which the one-mode rule
 * forbids: `--faint` is the dimmest ink that passes 4.5:1.
 *
 * A chip that is a legend — the request log's status families — passes its
 * colour as a class, so "5xx 13" says which thirteen.
 */
export function ChipCount({
  children,
  className,
  menu,
}: {
  children: React.ReactNode
  className?: string
  /** Keep the count at the end when the chip's choices open in a menu. */
  menu?: boolean
}) {
  return (
    <span
      data-slot="chip-count"
      className={cn(
        "numeric text-micro tabular-nums",
        "text-[color:var(--count-ink,var(--faint))]",
        menu && "ml-auto shrink-0 text-hint text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  )
}
