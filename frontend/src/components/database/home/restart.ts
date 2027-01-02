import { answers } from "@/lib/answers"
import { get, post } from "@/lib/api"
import { writes } from "@/lib/in-turn"
import type { DbFleetEntry } from "@/lib/types"
import type { PowerAction, PowerResponse } from "@/components/database/home/power"
import { settingsAddress } from "@/components/database/ops/settings-pending-model"
import type { DbConnectionSummary } from "@/components/database/shell/types"

type Reviewed = DbConnectionSummary | DbFleetEntry

/** The confirmation names the instance on the card, even if its name has since been reused. */
export function powerRequest(reviewed: Reviewed | undefined, action: PowerAction) {
  const container = reviewed?.container
  const unit = reviewed?.unit
  const id =
    reviewed && "containerId" in reviewed
      ? reviewed.containerId
      : typeof container === "object"
        ? container.id
        : undefined
  const service = typeof unit === "string" ? unit : unit?.name
  if (reviewed?.source === "docker" && id) return { action, expectedTarget: { containerId: id } }
  if (reviewed?.source === "host" && service) return { action, expectedTarget: { unit: service } }
  throw new Error(`The server has changed. Check its details and review the ${action} again.`)
}

export function matchesRestart(reviewed: Reviewed, now: DbConnectionSummary): boolean {
  if (!now?.power?.restart || settingsAddress(reviewed) !== settingsAddress(now)) return false
  if (reviewed.source !== now.source || reviewed.name !== now.name) return false
  const { container, unit } = reviewed
  if (typeof container === "string")
    return (
      now.power.via === "docker" &&
      container === now.container?.name &&
      "containerId" in reviewed &&
      Boolean(reviewed.containerId) &&
      reviewed.containerId === now.container?.id
    )
  if (typeof unit === "string") return now.power.via === "systemd" && unit === now.unit?.name
  return (
    "power" in reviewed &&
    reviewed.power.restart &&
    reviewed.power.via === now.power.via &&
    container?.id === now.container?.id &&
    container?.name === now.container?.name &&
    unit?.name === now.unit?.name
  )
}

/**
 * The power route resolves the saved connection again. A change made elsewhere
 * while the question was open need not have reached this page's poll yet.
 */
export async function requestRestart(reviewed: Reviewed | undefined) {
  const changed = "The server has changed. Check its details and review the restart again."
  if (!reviewed) throw new Error(changed)
  const path = `/databases/${reviewed.id}`
  const session = answers.session()
  const now = await writes.inTurn(
    [path],
    (signal) => get<DbConnectionSummary>(path, undefined, signal),
    { session, mark: answers.mark },
  )
  if (!matchesRestart(reviewed, now)) throw new Error(changed)
  // The connection can move again before the POST. Pin the target the server
  // must find when it resolves placement for the action itself.
  return post<PowerResponse>(`${path}/power`, powerRequest(reviewed, "restart"), {
    signal: session,
  })
}
