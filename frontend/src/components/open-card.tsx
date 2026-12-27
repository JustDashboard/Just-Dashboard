"use client"

import Link from "next/link"
import { useChoicePress } from "@/components/choice-row"
import { BlurFade } from "@/components/ui/blur-fade"
import { SpotlightBorder } from "@/components/ui/spotlight-border"
import { cn } from "@/lib/utils"

type OpenTarget =
  | { onOpen: () => void; href?: string; verb?: never }
  | { href: string; onOpen?: never; verb?: string }

/**
 * A large card you open: a repository on its shelf, a drawing with its
 * preview. Its name is a link for a destination (`href` alone) or a button
 * for an action (`onOpen`). The rest of the card takes the same press.
 *
 * Five cards had copied this shell by hand — the `BlurFade`, the lit edge, a
 * `<div>` taking the press behind the same `jsx-a11y` comment, a filter for
 * presses on the card's own controls, and a `<button>` on the name for the
 * keyboard — and lost what `ChoiceCard` had learnt on the way: a press that
 * ends a text selection is a selection, so selecting a repository's path no
 * longer opens it, and Cmd, Ctrl or Shift opens `href` in a new tab. Both
 * come from `useChoicePress`, the rule `ChoiceRow` and `ChoiceCard` take.
 *
 * The anatomy, top to bottom: `media` (a preview across the card's top), the
 * head — `mark`, the name with `aside` at the end of its line, `subtitle`
 * under it, then the `menu` last. The body is `children`, with `foot` on the
 * card's floor so a run of cards with different bodies still lines its feet up.
 *
 * `ChoiceCard` is not this: it *picks*, and its selection is its edge. This
 * opens, and carries no selection. A shelf with an `@container/open-card`
 * gives the name its own line when the mark and menu would crowd it out.
 */
export function OpenCard({
  index = 0,
  onOpen,
  href,
  verb,
  title,
  titleHint,
  mark,
  aside,
  subtitle,
  media,
  menu,
  foot,
  primary,
  children,
  className,
}: OpenTarget & {
  /** Position on the shelf, for the arrival stagger (capped). */
  index?: number
  /** The visible name. A link's verb can include context such as its owner. */
  title: string
  /** The name's native tooltip: the full path a truncated name stands for. */
  titleHint?: string
  /** What it is, drawn as itself, before the name. */
  mark?: React.ReactNode
  /** A reading at the end of the name's line: how far a branch has drifted. */
  aside?: React.ReactNode
  /** The lines under the name. */
  subtitle?: React.ReactNode
  /** A preview across the top of the card. */
  media?: React.ReactNode
  /** The card's `VerbMenu` ends the header. */
  menu?: React.ReactNode
  /** The card's floor: what it links, what is waiting on it. */
  foot?: React.ReactNode
  /** Marks the name as the item's primary control for the workspace's own reads. */
  primary?: boolean
  children?: React.ReactNode
  className?: string
}) {
  const press = useChoicePress({ href, onSelect: onOpen })
  const nameProps = {
    "data-workspace-primary": primary ? "" : undefined,
    title: titleHint,
    className:
      "block max-w-full min-w-0 truncate rounded-sm text-left text-title leading-5 font-semibold focus-ring @max-3xs/open-card:min-h-[44px] @max-3xs/open-card:min-w-[44px] @max-3xs/open-card:content-center @max-3xs/open-card:wrap-anywhere @max-3xs/open-card:whitespace-normal",
  }
  return (
    <BlurFade delay={Math.min(index, 11) * 0.03} className="h-full">
      <SpotlightBorder className="h-full">
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the pointer's larger target: the card's name is the control a keyboard opens it by */}
        <div
          data-slot="open-card"
          onClick={press.onClick}
          className={cn("group flex h-full min-w-0 cursor-pointer flex-col rounded-xl", className)}
        >
          {media}
          <div
            className={cn(
              "flex min-w-0 items-start gap-3 px-3.5 @max-3xs/open-card:flex-wrap @max-3xs/open-card:justify-between @max-3xs/open-card:gap-1 @max-3xs/open-card:px-2 @max-3xs/open-card:pt-2",
              media ? "py-3" : "pt-3.5",
            )}
          >
            {mark}
            <div className="min-w-0 flex-1 @max-3xs/open-card:order-last @max-3xs/open-card:basis-full">
              <div className="flex min-w-0 items-center gap-2 @max-3xs/open-card:flex-wrap @max-3xs/open-card:gap-y-1">
                {href && !onOpen ? (
                  <Link {...nameProps} href={href} aria-label={verb}>
                    {title}
                  </Link>
                ) : (
                  <button
                    type="button"
                    {...nameProps}
                    onClick={(event) => {
                      event.stopPropagation()
                      press.go()
                    }}
                  >
                    {title}
                  </button>
                )}
                {aside && (
                  <>
                    <span className="flex-1" />
                    {aside}
                  </>
                )}
              </div>
              {subtitle}
            </div>
            {/* Align the menu button with the name despite its taller touch target. */}
            {menu && (
              <div className="-mt-1 -mr-1.5 flex shrink-0 items-center @max-3xs/open-card:compact-toolbar">
                {menu}
              </div>
            )}
          </div>
          {children}
          {foot && <div className="mt-auto min-w-0">{foot}</div>}
        </div>
      </SpotlightBorder>
    </BlurFade>
  )
}
