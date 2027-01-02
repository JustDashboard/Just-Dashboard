"use client"

import { cn } from "@/lib/utils"
import { useField } from "@/components/form"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { segmentDestination, segmentTabStop } from "./segments-model"

/**
 * Show short choices together so operators can compare them before picking
 * one. Most groups have two to five options. Version and replica lists can
 * be longer, so they scroll within their field.
 *
 * It also owns preset buttons that need more than one line. Those share
 * the naming, keyboard controls and selection guard, with space between
 * rows for a finger instead of a sliding face.
 *
 * Radix lets a second press on the chosen segment clear it; here there is
 * always an answer, so an empty value is not passed on as one. `onReselect`
 * hears that second press, for a segment that opens something (a typed range).
 *
 * It always has a name. Inside a `Field` it is named by the field's visible
 * label (a `<label for>` cannot name a group); elsewhere `label` names it.
 *
 * It is drawn as Just Hub's segmented control (`ToggleGroup`): a
 * control-filled track, the choice on the chosen fill with no outline that
 * slides to the next one, and the segments that are not the choice in the
 * muted ink.
 */

/**
 * The three heights, one per place it stands: `inline` in a toolbar or a row
 * (24px, 32 under a finger, with the press box made up to 44), `sm` beside a
 * section's title or over a chart (32/40), `field` on a form's line beside an
 * input (36/44). Each is the whole track's.
 */
export type SegmentsSize = "inline" | "sm" | "field"

// `ToggleGroup` sizes `sm` and `default` itself. `inline` keeps its 24px by a
// 2px track round an 18px segment (26 under a finger). Whole class names, for
// Tailwind.
const SIZE: Record<SegmentsSize, { group: "sm" | "default"; track: string; item: string }> = {
  inline: { group: "sm", track: "p-0.5", item: "h-4.5 px-2 pointer-coarse:h-6.5" },
  sm: { group: "sm", track: "", item: "" },
  field: { group: "default", track: "", item: "" },
}

export type SegmentOption<T extends string> = {
  value: T
  label: React.ReactNode
  /** Spell out a short label such as "1h" or name a choice shown as a glyph. */
  ariaLabel?: string
  /** Expand a short preset such as "At boot" on hover. */
  title?: string
  /** Drawn before the label at the size the segment's height takes. */
  icon?: React.ReactNode
  mono?: boolean
  /** An option can be shown and refused, as a choice the reader's role does not have. */
  disabled?: boolean
}

export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
  onReselect,
  activation = "automatic",
  size = "sm",
  disabled,
  fill,
  presets,
  scrollable,
  id,
  className,
}: {
  /**
   * The group's accessible name: "Python version", "Health check 1 kind".
   * Inside a `Field` the field's label names it and this may be left out.
   */
  label?: string
  /** The choice; a value that is not one of the options shows none chosen. */
  value: T | ""
  options: readonly SegmentOption<T>[]
  onChange: (value: T) => void
  /** The chosen segment was pressed again. */
  onReselect?: (value: T) => void
  /** Require a press when a change commits work, discards a draft or hands off focus. */
  activation?: "automatic" | "manual"
  size?: SegmentsSize
  disabled?: boolean
  /** Share the field's width equally, or by label width on a phone with "auto". */
  fill?: boolean | "auto"
  /** Separate, wrapping buttons for presets that can also be entered by hand. */
  presets?: boolean
  /** Keep long runs of choices together in a narrow space. */
  scrollable?: boolean
  id?: string
  className?: string
}) {
  const field = useField()
  // A label given here is the name the callers' specs and readers know; the
  // field's label stands in only when there is none.
  const named = label
    ? { "aria-label": label }
    : field
      ? { "aria-labelledby": field.labelId }
      : undefined
  if (!named && process.env.NODE_ENV !== "production") {
    console.error("Segments needs a label, or a Field around it to name it.")
  }
  const sized = SIZE[size]
  const manual = activation === "manual"
  const tabStop = segmentTabStop(options, value)
  return (
    <ToggleGroup
      id={id}
      type="single"
      rovingFocus={manual}
      variant="outline"
      size={sized.group}
      spacing={presets ? 1 : 0}
      {...named}
      scrollable={scrollable && fill ? "fill" : scrollable}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) onChange(next as T)
        else if (value) onReselect?.(value)
      }}
      className={cn(
        sized.track,
        presets && "flex-wrap gap-1.5",
        fill && (scrollable ? "min-w-full" : "w-full"),
        // Keep even shares while they fit. The scroll range must cover
        // every full label, including "A masked branch" beside "Nothing".
        fill &&
          scrollable &&
          "grid w-min auto-cols-[minmax(max-content,1fr)] grid-flow-col gap-0 px-0.5",
        fill === "auto" && !scrollable && "max-sm:flex-wrap max-sm:pointer-coarse:gap-y-3",
        className,
      )}
    >
      {options.map((option, index) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          aria-label={option.ariaLabel}
          title={option.title}
          disabled={option.disabled}
          {...(!manual && {
            tabIndex: index === tabStop ? 0 : -1,
            onKeyDown: (event) => {
              if (
                event.defaultPrevented ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey
              )
                return
              const target = event.currentTarget
              const group = target.parentElement
              if (!group) return
              const next = segmentDestination(options, index, event.key, group.dir === "rtl")
              if (next === undefined) return
              event.preventDefault()
              // Moving to the end we're already on must not run onReselect.
              if (next < 0 || next === index) return
              const radio =
                group.querySelectorAll<HTMLButtonElement>(':scope > [role="radio"]')[next]
              if (!radio || radio.disabled) return
              radio.focus()
              const choice = options[next].value
              if (choice !== value) onChange(choice)
            },
          })}
          className={cn(
            "min-w-0 text-xs data-[state=off]:text-muted-foreground",
            // A count inside the chosen segment takes its ink (`ChipCount`).
            "data-[state=on]:[--count-ink:currentColor]",
            sized.item,
            presets &&
              "px-2 text-muted-foreground data-[state=on]:border-brand data-[state=on]:bg-row-hover data-[state=on]:text-foreground pointer-coarse:min-w-11",
            fill && !scrollable && "flex-1",
            fill && scrollable && "min-w-11 px-0.5",
            // Split the spare space after the words fit. "Through nginx" needs
            // more of a narrow track than "DNS" does.
            fill === "auto" && !scrollable && "max-sm:flex-none max-sm:grow max-sm:px-px",
            option.mono && "font-mono",
          )}
        >
          {option.icon}
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
