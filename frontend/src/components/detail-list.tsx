"use client"

import { createContext, useContext } from "react"
import { cn } from "@/lib/utils"
import { MonoValue } from "@/components/wire/mono-value"
type Size = "xs" | "body"

const SizeContext = createContext<Size>("xs")

/**
 * Labels and their values, stacked: the replacement for the `<dl>` grids each
 * card used to hand-roll with its own column widths, and for the five local
 * "label, then value, ruled" lists that differed only in the label's width
 * and the text's size.
 *
 * - `ruled` draws a hairline between rows, for a list read as a record (a
 *   file's details, a runtime's facts) rather than a few lines in a card.
 * - `labelWidth="fixed"` gives every label one column (8rem), so two lists
 *   one over the other line up; `auto` (the default) is as wide as the
 *   longest label.
 * - `size="body"` is for a list that is the page's subject; `xs` (the
 *   default) for one inside a card or a pane.
 */
export function DetailList({
  ruled,
  stackOnNarrow,
  labelWidth = "auto",
  size = "xs",
  className,
  ...props
}: React.ComponentProps<"dl"> & {
  ruled?: boolean
  /** Give each label and its value a line when there is less than 16rem for the pair. */
  stackOnNarrow?: boolean
  labelWidth?: "auto" | "fixed"
  size?: Size
}) {
  return (
    <SizeContext.Provider value={size}>
      <dl
        data-slot="detail-list"
        data-ruled={ruled || undefined}
        className={cn(
          "grid",
          labelWidth === "fixed"
            ? stackOnNarrow
              ? "grid-cols-[minmax(0,8rem)_minmax(0,1fr)]"
              : "grid-cols-[8rem_minmax(0,1fr)]"
            : "grid-cols-[minmax(0,auto)_minmax(0,1fr)]",
          // The space between the two is the label's own where there is a rule, or the rule
          // would break between them.
          ruled
            ? "gap-0 *:border-t *:border-hairline *:py-2 [&>*:nth-child(-n+2)]:border-t-0 [&>dt]:pr-4"
            : "gap-x-4 gap-y-1.5",
          stackOnNarrow && [
            "@container/details @max-3xs/details:*:col-span-full @max-3xs/details:*:wrap-anywhere",
            ruled
              ? "@max-3xs/details:[&>dd]:border-t-0 @max-3xs/details:[&>dd]:pt-0 @max-3xs/details:[&>dt]:pb-1"
              : "@max-3xs/details:[&>dt:not(:first-child)]:mt-2",
          ],
          className,
        )}
        {...props}
      />
    </SizeContext.Provider>
  )
}

/**
 * One row of a `DetailList`: the label, then the value. `mono` marks a name the
 * host gave (a path, an id), which wraps after its separators (`MonoValue`),
 * `code` a value that is code (a command, a hash),
 * `icon` draws a glyph before the label, and `after` sits at the value's end (a
 * copy button, a link).
 */
export function Detail({
  label,
  mono,
  code,
  icon: Glyph,
  after,
  children,
  className,
}: {
  label: React.ReactNode
  mono?: boolean
  code?: boolean
  icon?: React.ComponentType<{ className?: string }>
  after?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  const size = useContext(SizeContext) === "body" ? "text-body" : "text-xs"
  return (
    <>
      <dt
        className={cn(
          "text-muted-foreground",
          size,
          Glyph && "inline-flex min-w-0 items-center gap-1.5",
        )}
      >
        {Glyph && <Glyph aria-hidden className="size-3.5 shrink-0" />}
        {label}
      </dt>
      <dd
        className={cn(
          "min-w-0",
          size,
          mono && "font-id",
          code && "font-mono",
          after !== undefined && "flex items-center gap-2",
          className,
        )}
      >
        {after !== undefined ? (
          <span className="min-w-0 truncate">{children}</span>
        ) : mono && typeof children === "string" ? (
          <MonoValue value={children} />
        ) : (
          children
        )}
        {after}
      </dd>
    </>
  )
}
