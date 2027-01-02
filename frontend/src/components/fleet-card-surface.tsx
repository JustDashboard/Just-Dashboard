"use client"

import { useChoicePress } from "@/components/choice-row"
import { BorderBeam } from "@/components/ui/border-beam"
import { SpotlightBorder } from "@/components/ui/spotlight-border"
import { cn } from "@/lib/utils"

/**
 * The press and live edge a project and a database used to draw separately.
 * Each fleet keeps its own arrival, height and layout, including the real
 * link on the name and the independent controls beside it.
 */
export function FleetCardSurface({
  href,
  busy,
  className,
  children,
}: {
  href: string
  busy: boolean
  className?: string
  children: React.ReactNode
}) {
  const press = useChoicePress({ href })
  return (
    <SpotlightBorder className="h-full">
      {busy && (
        <span aria-hidden className="pointer-events-none absolute -inset-px rounded-xl">
          <BorderBeam size={80} duration={4} />
        </span>
      )}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the name is the keyboard link, the surface only enlarges the pointer target */}
      <div
        data-slot="fleet-card-surface"
        onClick={press.onClick}
        className={cn(
          "group group/choice flex h-full min-w-0 cursor-pointer flex-col rounded-xl",
          className,
        )}
      >
        {children}
      </div>
    </SpotlightBorder>
  )
}
