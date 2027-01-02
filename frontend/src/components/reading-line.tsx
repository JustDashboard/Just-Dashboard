import { useId } from "react"
import Link from "next/link"
import { nameSays } from "@/lib/label-words"
import { cn } from "@/lib/utils"
import type { Icon } from "@/components/icons"
import type { Tone } from "@/components/tone"
import { WireMark } from "@/components/wire/wire"
import { Meter } from "@/components/meter"

/**
 * A reading keeps its unit with its value. Under "Traffic", the reader
 * sees "21.4 requests a minute" alongside its mark and detail.
 *
 * The project's Overview introduced these lines in 0.8.5. Every state
 * keeps the same height so readings can arrive without moving the rows
 * below. Use `NoReading` to hold the place of a missing value.
 *
 * With `href` the line is a way to the page that has the rest, and `label` is
 * where it goes. With `onPress` it is a button that does something on the page
 * it is on (a log lens's reading narrows the log to the lines it counts), and
 * `label` is what the press does. The button sits over the content so it has one
 * accessible name and the reading can include rich detail. Without either it is a reading and nothing
 * else, so it takes no hover wash and no place in the tab order.
 *
 * With `action` the line ends on the verb that answers it — a small outline
 * button, *Schedule* beside "None of the 6 is backed up on a schedule" — and
 * that verb is the line's one press: the line is then neither a link nor a
 * button, since a control cannot sit inside either. The button is shorter
 * than the line, so a reading that gains or loses its verb keeps its height.
 */
/**
 * A reading line's height, for a cell that stands in a run of them without
 * being one — the Overview's one-disk storage band. 10 + 14 + 19.25 + 16.5
 * + 10: the padding, the eyebrow's micro line, the reading and its detail. The
 * band had it as `min-h-17`, the 68 the lines were while the eyebrow sat on a
 * 15px line; when the micro step took its own 14px line the lines became 67
 * and the band did not, so a server's sixth cell grew a pixel when it landed.
 * It happened again when every type step grew a pixel: the reading and its
 * detail are set at a ratio of their size, so the lines became 69.75 and the
 * band, still 67, was three pixels under the bone that stood for it.
 */
export const readingLineHeight = "min-h-[4.359375rem]"

/**
 * A line pressed as a button is named by what the press does: the button is
 * laid over the line and holds no words, so without a `label` it would have no
 * name at all.
 */
type ReadingPress =
  | {
      /** The line is a button that does this. Not read with `href`. */
      onPress: () => void
      /** A filter says whether it is active. Omit for a one-time action. */
      pressed?: boolean
      /** What a press does, as the button's accessible name. */
      label: string
    }
  | {
      onPress?: undefined
      pressed?: never
      /** Where the line goes, as the link's accessible name. */
      label?: string
    }

export function ReadingLine({
  href,
  onPress,
  pressed,
  label,
  mark,
  name,
  children,
  hint,
  meter,
  action,
  wrap = false,
  className,
}: ReadingPress & {
  href?: string
  /** A `ReadingMark`: the measure's glyph on its own hue, or on the reading's tone. */
  mark: React.ReactNode
  name: React.ReactNode
  children: React.ReactNode
  hint?: React.ReactNode
  /** Allow a complete value and hint to grow, including any inline press targets. */
  wrap?: boolean
  /** A part of a known whole, such as the share of a configured limit. */
  meter?: React.ReactNode
  /**
   * The verb that answers the reading, after the value and detail. The
   * line's one press: `href` and `onPress` are not read beside it.
   */
  action?: React.ReactNode
  className?: string
}) {
  const reading = useId()
  const measure = useId()
  const row = wrap
    ? "block min-h-[1.375em] wrap-anywhere whitespace-normal"
    : "block h-[1.375em] truncate"
  // A link named by `label` ("CPU on Metrics") is laid over the line, as the
  // button is, rather than wrapped around it: around the reading and its
  // detail it held words its name did not, and a voice user who says what
  // they see could not press it (WCAG 2.5.3, axe `label-content-name-mismatch`).
  // The reading and its detail are the link's description, so a screen
  // reader still hears them, and are hidden as words of the line itself.
  const described = Boolean(href && label)
  // A line pressed by a named link or button laid over it has its measure's
  // name said by that name, so the eyebrow is not read a second time after it.
  // A name that leaves the eyebrow's words out keeps them readable.
  const overlaid = Boolean(label && !action && (href || onPress)) && nameSays(label, name)
  const body = (
    <>
      {mark}
      <span className="block min-w-0 flex-1 @max-3xs/readings:contents">
        <span
          id={measure}
          aria-hidden={overlaid || undefined}
          className="eyebrow flex items-center gap-1.5"
        >
          {name}
        </span>
        <span
          id={reading}
          aria-hidden={described || undefined}
          className="block min-w-0 @max-3xs/readings:col-span-full @max-3xs/readings:[&>span]:h-auto @max-3xs/readings:[&>span]:whitespace-normal"
        >
          {/* Normally each row is one line tall: an address set in
              the mono face sits on its own baseline and grew the row a pixel,
              so a line with one stood taller than its bone and than a line
              without. */}
          <span className={cn(row, "text-body leading-snug font-medium")}>{children}</span>
          {/* The line's third row holds its place when there is no detail, so
              a line with a hint and one without are the same height. */}
          <span className={cn(row, "text-hint leading-snug text-muted-foreground")}>
            {hint ?? " "}
          </span>
        </span>
      </span>
      {meter && <span className="hidden w-32 shrink-0 sm:block 2xl:w-48">{meter}</span>}
      {action && (
        <span className="flex shrink-0 items-center gap-2 @max-3xs/readings:col-span-full @max-3xs/readings:min-w-0 @max-3xs/readings:flex-wrap @max-3xs/readings:[&>a]:min-w-0 @max-3xs/readings:[&>a]:whitespace-normal">
          {action}
        </span>
      )}
    </>
  )
  const shape = cn(
    "flex min-w-0 items-center gap-3.5 rounded-lg px-2 py-2.5",
    readingLineHeight,
    // With enlarged text the mark shares a row with the name. Give the
    // words the full width below it and reserve room for the same wraps
    // while waiting for the first reading and between samples.
    "@max-3xs/readings:grid @max-3xs/readings:grid-cols-start-main @max-3xs/readings:gap-1 @max-3xs/readings:wrap-anywhere",
    "@max-3xs/readings:min-h-36 @max-3xs/readings:content-center",
  )
  if (action)
    return (
      <div data-slot="reading-line" className={cn(shape, className)}>
        {body}
      </div>
    )
  if (!href && onPress)
    return (
      <div
        data-slot="reading-line"
        className={cn(
          shape,
          "relative transition-colors",
          // Forced colours hide the fill. Keep selection inside the row and
          // the keyboard's focus ring outside it on the button.
          pressed
            ? "bg-accent forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]"
            : "hover:bg-row-hover",
          className,
        )}
      >
        {body}
        {/* The type asks a pressed line for its label; a caller the type
            does not reach is named by the line's own words, never by none. */}
        <button
          type="button"
          onClick={onPress}
          aria-pressed={pressed}
          aria-label={label || undefined}
          aria-labelledby={label ? undefined : `${measure} ${reading}`}
          className="absolute inset-0 rounded-lg focus-ring"
        />
      </div>
    )
  if (!href)
    return (
      <div data-slot="reading-line" className={cn(shape, className)}>
        {body}
      </div>
    )
  // Without a label the line's own words are the link's name, and they are
  // all in it.
  if (!label)
    return (
      <Link
        href={href}
        data-slot="reading-line"
        className={cn(shape, "focus-ring transition-colors hover:bg-row-hover", className)}
      >
        {body}
      </Link>
    )
  return (
    <div
      data-slot="reading-line"
      className={cn(shape, "relative transition-colors hover:bg-row-hover", className)}
    >
      {body}
      <Link
        href={href}
        aria-label={label}
        aria-describedby={described ? reading : undefined}
        className="absolute inset-0 rounded-lg focus-ring"
      />
    </div>
  )
}

/**
 * A reading's mark: its glyph on the measure's own hue (§10's `HUE`), or on
 * the tone of what is wrong with it once it is past a line, so the line that
 * needs looking at is the one in amber or red. The host Overview, a PM2
 * application and the database home each drew this switch under a name of
 * their own.
 *
 * `glyph` is an icon component; a mark that is not one (an application's
 * interpreter) is passed as `children`. `success` is not a reading's worry and
 * draws as the hue.
 */
export function ReadingMark({
  tone = "default",
  hue,
  glyph: Glyph,
  children,
  className,
}: {
  tone?: Tone
  hue?: string
  glyph?: Icon
  children?: React.ReactNode
  className?: string
}) {
  const drawn = Glyph ? <Glyph aria-hidden /> : children
  if (tone === "warning" || tone === "danger")
    return (
      <WireMark size="md" tone={tone} className={className}>
        {drawn}
      </WireMark>
    )
  return (
    <WireMark size="md" hue={hue} className={className}>
      {drawn}
    </WireMark>
  )
}

/** A reading that has not arrived, in the reading's own place and height. */
export function NoReading({ children }: { children: React.ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>
}

/**
 * A run of reading lines: two columns from `xl`, out by the lines' own inset
 * so their marks stand on the page's edge and only the hover wash passes it.
 */
export function ReadingLines({
  className,
  reflow,
  ...props
}: React.ComponentProps<"div"> & {
  /** Let measurements and their action wrap when enlarged text leaves too little room on a phone. */
  reflow?: boolean
}) {
  return (
    <div
      data-slot="reading-lines"
      className={cn(
        "-mx-2 grid min-w-0 gap-x-6 xl:grid-cols-2",
        reflow && "max-sm:@container/readings",
        className,
      )}
      {...props}
    />
  )
}

/** A named meter for a value with a meaningful limit. */
export function ReadingLevel({
  value,
  tone = "default",
  label,
}: {
  /** 0–100. */
  value: number
  tone?: Tone
  /** The meter's name: the measure, or what the bar measures if the words say a rate. */
  label: string
}) {
  return (
    <span className="flex h-9 items-center">
      <Meter value={value} tone={tone} label={label} />
    </span>
  )
}
