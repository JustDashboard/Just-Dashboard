"use client"

import { useMemo, useRef, useState } from "react"
import Link from "@/components/link"
import { usePathname, useSearchParams } from "next/navigation"
import { ArrowLeft, MagnifyingGlass, MoreHorizontal } from "@/components/icons"
import { NAV_ORDER, SessionActions, useStackOccupant } from "@/components/dock"
import { useCommandPalette } from "@/components/shell/command-palette"
import { pageTitle } from "@/components/shell/nav"
import { phoneTabs, tabFor, wholeScreen } from "@/components/shell/phone-tabs"
import { useWholeScreenHeld } from "@/components/shell/whole-screen"
import { useChosenFace } from "@/components/ui/chosen-face"
import { useSidebar } from "@/components/ui/sidebar"
import { useAuth } from "@/hooks/use-auth"
import { useHiddenSections } from "@/hooks/use-hidden-sections"
import { useSoftKeyboard } from "@/hooks/use-soft-keyboard"
import { useShortTouch } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"

/**
 * The phone's navigation: three places, More, and a round Search beside them,
 * in glass over the foot of every page.
 *
 * It is a landmark of links, with More a button because it opens the navigation
 * screen rather than going anywhere. The page's own tab says so with
 * `aria-current`, and every page outside the first three lights More.
 *
 * The bar is in the bottom stack (`components/dock.tsx`) under every other bar,
 * so a save bar, a dock and a toast stand above it and the page's last row
 * scrolls clear of it. What scrolls under it dissolves into the ground first,
 * or a line of text would be read through the glass.
 *
 * Its sizes are in pixels: the words are 11px as a phone draws them, and grow
 * with the reader's own text only as far as a quarter of the screen lets them.
 *
 * While the on-screen keyboard is up it stands below the screen's edge rather
 * than leaving the page: Search is what the palette gives the focus back to, and
 * it does so before the keyboard has gone.
 */
function TabBar({ aside }: { aside: boolean }) {
  const pathname = usePathname()
  const { can } = useAuth()
  const { hidden } = useHiddenSections()
  const { openMobile, setOpenMobile } = useSidebar()
  const palette = useCommandPalette()
  const short = useShortTouch()
  const [bar, setBar] = useState<HTMLElement | null>(null)
  useStackOccupant(aside ? null : bar, "bar", { order: NAV_ORDER })
  const track = useRef<HTMLDivElement>(null)
  const face = useChosenFace(track, "[aria-current]")
  const tabs = useMemo(() => phoneTabs(hidden, can), [hidden, can])
  const current = tabFor(tabs, pathname)
  const stop = cn(
    "relative flex items-center justify-center rounded-full px-[2px] font-semibold whitespace-nowrap text-foreground focus-ring-inset transition-colors select-none active:opacity-60 aria-[current]:text-brand forced-colors:aria-[current]:text-[HighlightText] forced-colors:aria-[current]:forced-color-adjust-none forced-colors:aria-[current]:[--ring:HighlightText] [&>svg]:size-[22px] [&>svg]:shrink-0",
    short ? "gap-[6px]" : "flex-col gap-[2px]",
  )
  const word = (label: string) => (
    <span className="text-[max(11px,min(0.6875rem,5cqi))] leading-[1.2]">{label}</span>
  )
  return (
    <>
      {!aside && (
        <div
          aria-hidden
          // Not the scroller's own child, so it has no scroll to follow: it is
          // always there, which over the ground's own colour cannot be seen.
          className="scroll-edge-bottom-[calc(var(--bottom-nav,0px)+0.75rem)] pointer-events-none fixed inset-x-0 bottom-0 z-pane animate-none"
        />
      )}
      {/* The room under the bar is part of the measured box: a bar that only
          moved with the home indicator would not say that it had. */}
      <div
        ref={setBar}
        className={cn(
          "pointer-events-none fixed inset-x-0 bottom-0 z-float mx-auto max-w-[30rem] pr-[max(var(--gap),var(--safe-right))] pl-[max(var(--gap),var(--safe-left))] [--gap:min(1.25rem,20px)] *:pointer-events-auto",
          short ? "pb-[max(8px,var(--safe-bottom))]" : "pb-[max(var(--gap),var(--safe-bottom))]",
          aside && "not-focus-within:translate-y-full",
        )}
      >
        <div data-slot="tab-bar" className={cn("flex gap-[10px]", short ? "h-[52px]" : "h-[62px]")}>
          <nav aria-label="Main" className="@container glass-bar min-w-0 flex-1 rounded-full">
            <div
              ref={track}
              className="relative grid h-full [scrollbar-width:none] auto-cols-[minmax(max-content,1fr)] grid-flow-col overflow-x-auto rounded-full p-[4px] *:data-[slot=chosen-face]:glass-chosen"
            >
              {face}
              {tabs.map((tab) => (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={
                    tab !== current ? undefined : tab.href === pathname ? "page" : "true"
                  }
                  className={stop}
                >
                  <tab.icon />
                  {word(tab.label)}
                </Link>
              ))}
              <button
                type="button"
                // A page's own menu is often called More as well.
                aria-label="More pages"
                aria-haspopup="dialog"
                aria-expanded={openMobile}
                aria-current={current ? undefined : "true"}
                onClick={(event) => {
                  // The screen gives the keyboard back to what opened it, and a
                  // tap does not focus a button in every browser.
                  event.currentTarget.focus({ preventScroll: true })
                  setOpenMobile(true)
                }}
                className={stop}
              >
                <MoreHorizontal />
                {word("More")}
              </button>
            </div>
          </nav>
          <button
            type="button"
            aria-label="Search"
            aria-haspopup="dialog"
            onClick={(event) => palette.open(event.currentTarget)}
            className="glass-bar flex aspect-square h-full shrink-0 items-center justify-center rounded-full focus-ring [&>svg]:size-[22px] [&>svg]:stroke-current [&>svg]:stroke-[0.6] active:[&>svg]:opacity-60"
          >
            <MagnifyingGlass />
          </button>
        </div>
      </div>
    </>
  )
}

/** What this page leaves of the phone's frame. */
function usePhonePage() {
  const pathname = usePathname()
  const search = useSearchParams()
  const whole = wholeScreen(pathname, search.get("tab"))
  const held = useWholeScreenHeld()
  return { pathname, search: search.toString(), whole, barred: !whole && !held }
}

/**
 * The head of the phone's window. It is there only on a page that takes the
 * whole screen and has no head of its own: the way out, and the page's name, in
 * the room the tab bar gave up.
 */
export function PhoneHead() {
  const { pathname, search, whole, barred } = usePhonePage()
  // Where a page with nothing above it goes back to.
  const here = search ? `${pathname}?${search}` : pathname
  const [last, setLast] = useState("/")
  if (barred && last !== here) setLast(here)
  if (!whole?.leave) return null
  const back =
    whole.leave === "last"
      ? { href: last, label: pageTitle(last.split("?")[0]) ?? "the last page" }
      : whole.leave
  return (
    <header
      data-slot="phone-head"
      className={cn(
        "grid min-h-[52px] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 pr-[max(0.5rem,var(--safe-right))] pl-[max(0.5rem,var(--safe-left))]",
        // The terminal's pane runs to the window's edges, and its head with it.
        pathname === "/terminal" && "bg-card",
      )}
    >
      <Link
        href={back.href}
        aria-label={`Back to ${back.label}`}
        className="flex size-11 items-center justify-center rounded-full focus-ring active:opacity-60 [&>svg]:size-5"
      >
        <ArrowLeft />
      </Link>
      <span aria-hidden className="truncate text-sm font-semibold">
        {/* A database's assistant has no row of its own to be named by. */}
        {pageTitle(pathname.endsWith("/assistant") ? "/assistant" : pathname)}
      </span>
      <div className="flex justify-end">
        <SessionActions />
      </div>
    </header>
  )
}

/** The foot of the phone's window: the tab bar, and where sessions fold to above it. */
export function PhoneFoot() {
  const { whole, barred } = usePhonePage()
  const typing = useSoftKeyboard()
  return (
    <>
      {!whole?.leave && <SessionActions floating />}
      {barred && <TabBar aside={typing} />}
    </>
  )
}
