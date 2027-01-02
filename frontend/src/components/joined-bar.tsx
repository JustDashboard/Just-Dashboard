import { cn } from "@/lib/utils"

/** For each control in a `JoinedBar`: no corner of its own, its focus ring inside it, a finger's width. */
export const JOINED_PART = "h-full min-w-8 rounded-none focus-ring-inset pointer-coarse:min-w-11"

const SIZE = {
  // The coarse height leaves a full 44px inside the border.
  default:
    "h-8 rounded-full pointer-coarse:h-11.5 [&>:first-child]:rounded-l-full [&>:last-child]:rounded-r-full",
  compact:
    "h-(--control-compact) rounded-sm [&>:first-child]:rounded-l-sm [&>:last-child]:rounded-r-sm",
}

/**
 * Controls that are one idea on one fill: fetch, pull and push; a listing's
 * sort and view; how a log's lines are drawn. The ends take a control's shape,
 * the corners where two parts meet are square, and a faint line parts them.
 *
 * The parts are ghosts with `JOINED_PART`; a part that keeps a face of its own,
 * as Push does, fills its end of the bar. The ends are rounded on the parts and
 * not clipped by the bar, so a small part keeps the press box around it.
 *
 * Not for choosing one of several: that is `Segments`, or `ViewTabList` for the
 * views of a page.
 */
export function JoinedBar({
  label,
  size = "default",
  className,
  ...props
}: React.ComponentProps<"div"> & {
  /** What the controls are together, for a screen reader. */
  label?: string
  /** `compact` stands among the 28px controls of a pane's head. */
  size?: keyof typeof SIZE
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-slot="joined-bar"
      className={cn(
        "flex shrink-0 items-stretch border border-transparent bg-fill [&>*+*]:border-l [&>*+*]:border-hairline",
        SIZE[size],
        className,
      )}
      {...props}
    />
  )
}
