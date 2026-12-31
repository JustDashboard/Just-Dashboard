"use client"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const SEGMENT =
  "inline-flex shrink-0 items-center justify-center gap-1.5 px-2 text-xs transition-colors focus-ring-inset pointer-coarse:min-w-11"
const SEGMENT_ON = "bg-accent text-foreground"
const SEGMENT_OFF = "text-muted-foreground hover:bg-accent hover:text-foreground"

export function logSegment(active: boolean) {
  return cn(SEGMENT, active ? SEGMENT_ON : SEGMENT_OFF)
}

/**
 * A switch or a command on the strip above the lines. A switch is a segment
 * of the view group (`grouped`), filled while on; a command — Copy, Clear,
 * Pause — is a glyph with no ground of its own. The word appears once the
 * pane is wide enough for all of them; below that the glyph, the tooltip and
 * the accessible name carry it.
 */
export function ToolbarToggle({
  active,
  phone,
  grouped,
  onClick,
  icon: Icon,
  label,
  hint,
  extra,
}: {
  active?: boolean
  phone?: boolean
  grouped?: boolean
  onClick: () => void
  icon: React.ComponentType<{ className?: string }>
  label: string
  hint: string
  /** A reading that stays visible at every width — the held count. */
  extra?: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {grouped ? (
          <button
            type="button"
            aria-label={label}
            aria-pressed={active}
            onClick={onClick}
            className={logSegment(Boolean(active))}
          >
            <Icon className="size-3" />
            <span className="hidden @3xl:inline">{label}</span>
          </button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className={cn(
              "h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground pointer-coarse:h-11 pointer-coarse:min-w-11",
              phone && "h-11 min-w-11 [&_svg]:size-4",
              active && "bg-accent text-foreground",
            )}
            aria-label={label}
            aria-pressed={active}
            onClick={onClick}
          >
            <Icon className="size-3" />
            <span className="hidden @3xl:inline">{label}</span>
            {extra}
          </Button>
        )}
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}
