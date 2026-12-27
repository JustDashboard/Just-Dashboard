import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** One text column for an option and its metadata, independent of menu semantics. */
export function MenuItemText({
  children,
  hint,
  inlineHint,
}: {
  children: ReactNode
  hint?: ReactNode
  /** Keep a short reading beside the name when both fit and below it when they don't. */
  inlineHint?: boolean
}) {
  const label = "flex min-w-0 items-center gap-2 wrap-anywhere whitespace-normal"
  if (hint == null || hint === false || hint === "") {
    return (
      <span data-slot="menu-item-text" className={cn(label, "flex-1")}>
        {children}
      </span>
    )
  }
  return (
    <span
      data-slot="menu-item-text"
      className={cn(
        "flex min-w-0 flex-1 gap-y-0.5",
        inlineHint ? "flex-wrap items-center justify-between gap-x-3" : "flex-col",
      )}
    >
      <span className={label}>{children}</span>
      <span
        data-slot="menu-item-hint"
        className={cn(
          "min-w-0 text-hint wrap-anywhere whitespace-normal text-muted-foreground",
          inlineHint && "numeric",
        )}
      >
        {hint}
      </span>
    </span>
  )
}
