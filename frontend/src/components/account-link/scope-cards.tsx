"use client"

import { useId } from "react"
import { Check, Eye } from "@/components/icons"
import { scopeAllows, scopeName, SCOPES } from "@/lib/account-link"
import type { AccountLinkScope } from "@/lib/types"
import { MarkTile, type Mark } from "@/components/account-link/marks"
import { ChoiceCard, ChoiceCardHint, ChoiceCardTitle, ChoiceGrid } from "@/components/choice-card"

/**
 * Each scope drawn as what it lets the site touch: Observe only reads, Operate reaches Docker,
 * Maintain reaches this dashboard itself.
 */
const MARK: Record<AccountLinkScope, Mark> = {
  observe: { glyph: Eye, hue: "var(--tag-blue)" },
  operate: { product: "docker" },
  maintain: { brand: true },
}

/**
 * The three scopes as the choice they are: a mark, a name and what the site may then ask this
 * server to do, in the contract's words. What each one shares is the list under the cards, which
 * follows the card picked — said once there rather than in three paragraphs here.
 */
export function ScopeCards({
  value,
  onChange,
  disabled,
}: {
  /** None is chosen yet when it is absent. */
  value?: AccountLinkScope
  onChange: (scope: AccountLinkScope) => void
  disabled?: boolean
}) {
  const id = useId()
  return (
    <ChoiceGrid columns="fill" role="group" aria-label="Scope" className="auto-rows-auto">
      {SCOPES.map((scope) => (
        <ChoiceCard
          key={scope}
          aria-label={`Choose the ${scopeName(scope)} scope`}
          aria-describedby={`${id}-${scope}`}
          className="h-full flex-row gap-3 @max-3xs/choice-grid:flex-col"
          selected={value === scope}
          disabled={disabled}
          onClick={() => onChange(scope)}
        >
          <MarkTile mark={MARK[scope]} size="md" />
          <span className="flex w-full min-w-0 flex-col gap-1 wrap-anywhere">
            <span className="flex min-w-0 items-center justify-between gap-2">
              <ChoiceCardTitle>{scopeName(scope)}</ChoiceCardTitle>
              {scope === value && <Check aria-hidden className="size-4 shrink-0 text-brand" />}
            </span>
            <ChoiceCardHint id={`${id}-${scope}`}>{scopeAllows(scope)}</ChoiceCardHint>
          </span>
        </ChoiceCard>
      ))}
    </ChoiceGrid>
  )
}
