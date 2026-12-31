"use client"

import { useId } from "react"
import type { Role } from "@/lib/types"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { ROLE_SUMMARY } from "@/components/account/capabilities"
import { ROLE_MARK, ROLE_NAME } from "@/components/account/role"

const ROLES: Role[] = ["admin", "limited", "readonly"]

/**
 * Handing out a role, as the things it can be rather than a select of three
 * words. "limited" means nothing to somebody making their first key, and a
 * select could only show the sentence for the one already picked — the
 * choice is between the sentences, so all of them are on the cards (§4: a
 * choice between kinds is a card, and a card you pick carries the lit edge).
 */
export function RoleChoice({
  label,
  value,
  onChange,
  roles = ROLES,
}: {
  label: string
  value: Role
  onChange: (role: Role) => void
  /** The roles this person may hand out; a key never outranks its owner. */
  roles?: Role[]
}) {
  const name = useId()
  return (
    // No fieldset, as for the kind of an API key.
    <div role="group" aria-labelledby={name} className="min-w-0 space-y-1.5">
      <p id={name} className="text-body font-medium">
        {label}
      </p>
      <ChoiceGrid mode="single" join="always" label={label}>
        {roles.map((role) => (
          <ChoiceCard
            key={role}
            selected={value === role}
            onClick={() => onChange(role)}
            title={ROLE_NAME[role]}
            verb={ROLE_NAME[role]}
            description={ROLE_SUMMARY[role]}
            mark={ROLE_MARK[role]}
          />
        ))}
      </ChoiceGrid>
    </div>
  )
}
