import { Fragment } from "react"
import { cn } from "@/lib/utils"
import { monoBreaks } from "@/components/wire/mono-breaks"

/**
 * A mono value — a path, an address, a unit's name — that wraps only at its
 * separators: a `<wbr>` after each `/`, `.`, `:` and the like (`monoBreaks`), and the
 * browser's own break after a hyphen. `break-all` cut "links.batch" as
 * "link|s.batch" and an IPv6 address mid-group; this keeps every word whole.
 * A single word longer than the line (a digest) still breaks rather than
 * spilling. One that long also gives up its claim on a column's width
 * (`wrap-anywhere`), or a table would be as wide as the digest.
 *
 * Copying the value copies it whole: a `<wbr>` is not a character.
 */
export function MonoValue({
  value,
  className,
  ...props
}: { value: string; className?: string } & Omit<React.ComponentProps<"span">, "children">) {
  const pieces = monoBreaks(value)
  const long = pieces.some((piece) => piece.length > 24)
  return (
    <span
      className={cn("font-id", long ? "wrap-anywhere" : "wrap-break-word", className)}
      {...props}
    >
      {pieces.map((piece, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {piece}
        </Fragment>
      ))}
    </span>
  )
}
