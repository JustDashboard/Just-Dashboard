"use client"

import { ROLE_HUE, ROLE_MARK, ROLE_NAME } from "@/components/account/role"
import type { Capability, Role } from "@/lib/types"
import { cn } from "@/lib/utils"
import { LockClosed } from "@/components/icons"
import { ProductGlyphs } from "@/components/product-logo"
import { Tag } from "@/components/tag"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CAPABILITIES, ROLE_LADDER, ROLE_SUMMARY } from "@/components/account/capabilities"

/**
 * Each role adds to the one above it. Show the roles beyond this account's
 * too, to explain missing pages. The session's actual capabilities decide
 * what is available, even when they differ from the usual role.
 */
export function RoleLadder({ role, can }: { role: Role; can: (key: Capability) => boolean }) {
  const reached = ROLE_LADDER.indexOf(role)
  return (
    <ol aria-label="Roles" className="min-w-0 divide-y divide-hairline">
      {ROLE_LADDER.map((rung, index) => {
        const Mark = ROLE_MARK[rung]
        const lit = index <= reached
        const hue = ROLE_HUE[rung]
        const adds = CAPABILITIES.filter((cap) => cap.from === rung)
        return (
          <li
            key={rung}
            className="flex min-w-0 flex-col gap-x-5 gap-y-2 py-3 first:pt-0 last:pb-0 sm:flex-row"
          >
            <div className="flex min-h-6 min-w-0 items-center gap-2 sm:w-48 sm:shrink-0 sm:self-start">
              <Mark
                aria-hidden
                className="size-4 shrink-0"
                style={{ color: lit ? hue : "var(--muted-foreground)" }}
              />
              <Explained tip={ROLE_SUMMARY[rung]}>
                <span
                  className={cn(
                    "min-w-0 truncate text-body font-semibold",
                    !lit && "text-muted-foreground",
                  )}
                >
                  {ROLE_NAME[rung]}
                </span>
              </Explained>
              {rung === role && <Tag className="text-brand">your role</Tag>}
            </div>
            <ul className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1.5">
              {adds.map((cap) => {
                const held = can(cap.key)
                const Glyph = held ? cap.icon : LockClosed
                return (
                  <li
                    key={cap.key}
                    className={cn(
                      "flex min-h-6 min-w-0 items-center gap-1.5",
                      !held && "text-muted-foreground",
                    )}
                  >
                    <Glyph aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <Explained tip={cap.description}>
                      <span className="min-w-0 truncate text-body font-medium">{cap.title}</span>
                    </Explained>
                    {cap.products && <ProductGlyphs ids={cap.products} />}
                    <span className="sr-only">
                      {held ? "Granted." : `Not in the ${role} role.`}
                    </span>
                  </li>
                )
              })}
            </ul>
          </li>
        )
      })}
    </ol>
  )
}

/** A name whose sentence is its tooltip, for the pointer and for the keyboard. */
function Explained({ tip, children }: { tip: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- takes the keyboard so that its tooltip can be read without a pointer
          tabIndex={0}
          className="flex min-w-0 cursor-help rounded-sm focus-ring"
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs leading-relaxed">{tip}</TooltipContent>
    </Tooltip>
  )
}
