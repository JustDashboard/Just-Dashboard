"use client"

/**
 * The list's width from which an account's tags stand beside its name rather
 * than under it. Measured on the list itself: the rail beside the page takes
 * its share of every window.
 */
export const TAGS_BESIDE_FROM = 640

/**
 * What an account is, on the line under its name where the list is too
 * narrow to hold it beside: a phone's card.
 *
 * At large text sizes the session count can take the whole reserved line.
 * Let the tags wrap below it while keeping the count first. On the narrowest
 * phone the tags stand closer, so the connection's own administrator still
 * says both beside its sessions.
 */
export function TagsUnder({ children }: { children: React.ReactNode }) {
  return (
    <span
      data-slot="account-tags"
      className="flex h-[1.125rem] min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 overflow-hidden whitespace-nowrap @max-xs/choice:gap-x-1 @max-3xs/choice:h-auto @max-xs/choice:[&_[data-slot=tag]]:px-1"
    >
      {children}
    </span>
  )
}

/** The quiet word a card's line holds when the account has no tag to show. */
export function QuietWord({ children }: { children: React.ReactNode }) {
  return <span className="text-hint text-muted-foreground">{children}</span>
}
