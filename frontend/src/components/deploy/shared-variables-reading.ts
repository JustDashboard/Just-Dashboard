import { plural } from "@/lib/format"
import type { DeploymentSharedVariable } from "@/lib/types"

/**
 * What the server's Shared variables page says about the list as a whole,
 * kept apart from the page so it is tested in `bun test src`: the count on
 * the section's head.
 */

/** A variable some reader still runs an earlier value of. */
export function notLiveYet(variable: Pick<DeploymentSharedVariable, "usedBy">) {
  return variable.usedBy.some((use) => use.waiting)
}

/** The section head's count: "4 variables · 2 not live yet". */
export function sharedCount(variables: Pick<DeploymentSharedVariable, "usedBy">[]): string {
  const waiting = variables.filter(notLiveYet).length
  return [plural(variables.length, "variable"), waiting > 0 && `${waiting} not live yet`]
    .filter(Boolean)
    .join(" · ")
}
