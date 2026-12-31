import type { DeploymentSharedVariable } from "@/lib/types"

/**
 * What the server's Shared variables page says about the list as a whole,
 * kept apart from the page so it is tested in `bun test src`: the state
 * beside the page's name.
 */

/** A variable some reader still runs an earlier value of. */
export function notLiveYet(variable: Pick<DeploymentSharedVariable, "usedBy">) {
  return variable.usedBy.some((use) => use.waiting)
}

/** The page's one state, beside its name: what is not live yet, or that everything read is. */
export function sharedState(variables: Pick<DeploymentSharedVariable, "usedBy">[]): {
  tone: "running" | "warning" | "unknown"
  label: string
} {
  const waiting = variables.filter(notLiveYet).length
  if (waiting > 0) return { tone: "warning", label: `${waiting} not live yet` }
  return variables.some((variable) => variable.usedBy.length > 0)
    ? { tone: "running", label: "All live" }
    : { tone: "unknown", label: "Not read yet" }
}
