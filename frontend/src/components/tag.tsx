import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"
import type { Tone } from "@/components/tone"

/**
 * A tone colours the word and leaves the fill alone: coloured fills down a
 * table's column would be louder than the rows they annotate.
 */
const TONE: Record<Tone, string> = {
  // The faint ink, so an untinted tag steps back from the title it annotates.
  default: "text-faint",
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
}

/**
 * The mark for a fixed property of the row it sits in: `ed25519`, `read-only`,
 * `self-signed`, `security`.
 *
 * A word on a quiet fill, with no edge. The fill is the opaque sunken ground:
 * it holds the word's contrast whatever the row under it does, where a light
 * fill lost it on a row that is hovered or chosen. It is no taller than the
 * word's own line, so a tag never makes its row grow.
 *
 * `mono` is for contents that are not words: a cipher suite, a port map, a
 * config hash, a dependency's name. They take the type of a machine-given
 * name.
 *
 * Three things it is deliberately not:
 *
 *   A status. A live running/stopped/failed state, or a health verdict, is
 *   `Status` in `components/status-dot.tsx` — a dot and a word. Using a tag for
 *   state puts two vocabularies on screen for one idea.
 *
 *   A count. `12 lines`, `3 changes`, `5 selected` are numbers, and a number
 *   belongs in `.numeric` text next to its label, not in a container.
 *
 *   A sentence. If the thing to say is "answers 200 without redirecting", it
 *   is prose and belongs in the row's secondary line or in a `Notice`.
 */
export function Tag({
  tone = "default",
  hue,
  mono,
  icon: Icon,
  asChild,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"span"> & {
  tone?: Tone
  /**
   * A colour that is not a signal, as a CSS colour variable: a change's
   * (`var(--git-modified)`), a label's own (`var(--tag-blue)`). It is the
   * word's colour, as a tone's is, and wins over `tone`, which stays for the
   * four signal tones.
   */
  hue?: string
  /** For values that are literal strings from the host — a cipher, a port map. */
  mono?: boolean
  icon?: React.ComponentType<{ className?: string }>
  /** For the handful of tags that are also links — a published port. */
  asChild?: boolean
}) {
  // `asChild` hands the classes to the caller's own element — Slot takes a
  // single child, so the icon prop is not available on that path and the caller
  // composes its own contents.
  const Comp = asChild ? Slot.Root : "span"
  return (
    <Comp
      data-slot="tag"
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 rounded-sm bg-surface-sunken px-1.5 text-micro leading-[1.5] font-medium whitespace-nowrap",
        mono && "font-id",
        TONE[tone],
        className,
      )}
      style={hue ? { color: hue, ...style } : style}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {Icon && <Icon className="size-2.5 shrink-0" />}
          {children}
        </>
      )}
    </Comp>
  )
}
