"use client"

import {
  Check,
  ChevronDown,
  LockClosed,
  LockOpen,
  ShieldCheck,
  type Icon,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { MODE_LABEL, type AssistantMode } from "@/components/assistant/settings"

const MODE_ICON: Record<AssistantMode, Icon> = {
  ask: LockClosed,
  changes: ShieldCheck,
  full: LockOpen,
}

/**
 * How much it may do before it asks, chosen beside the press that asks: a line a
 * mode, its lock and its name, the words being the choice. What each lets it do is
 * said on the settings page's Default mode. Full access is amber on the toolbar for
 * as long as it is on: it is the one setting here a person should not lose sight of.
 */
export function ModeMenu({
  mode,
  onChange,
}: {
  mode: AssistantMode
  onChange: (mode: AssistantMode) => void
}) {
  const Mark = MODE_ICON[mode]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-slot="mode-menu"
          data-mode={mode}
          aria-label={`Permissions: ${MODE_LABEL[mode]}`}
          className={cn(
            "gap-1.5 text-hint",
            mode === "full"
              ? "text-warning hover:text-warning"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Mark aria-hidden className="size-3.5" />
          <span className="@max-sm/prompt-tools:hidden">{MODE_LABEL[mode]}</span>
          <ChevronDown aria-hidden className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {(Object.keys(MODE_LABEL) as AssistantMode[]).map((option) => {
          const OptionMark = MODE_ICON[option]
          return (
            <DropdownMenuItem key={option} onSelect={() => onChange(option)} className="gap-2.5">
              <OptionMark
                aria-hidden
                className={cn(
                  "size-4 shrink-0",
                  option === "full" ? "text-warning" : "text-muted-foreground",
                )}
              />
              <span className="flex-1 whitespace-nowrap">{MODE_LABEL[option]}</span>
              {option === mode && <Check aria-hidden className="size-3.5 shrink-0" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
