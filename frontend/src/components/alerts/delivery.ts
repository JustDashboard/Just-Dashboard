import { plural } from "@/lib/format"
import type { NotificationDelivery } from "@/lib/types"

/** Count recipients once, even while a channel waits for its next attempt. */
export function deliveryOutcome({
  delivered,
  failed,
  pending = 0,
}: {
  delivered: number
  failed: number
  pending?: number
}) {
  if (!delivered && !failed && !pending) return "no channel to tell"
  return [
    delivered > 0 && `told ${plural(delivered, "channel")}`,
    pending > 0 && `${pending} pending`,
    failed > 0 && `${failed} failed`,
  ]
    .filter(Boolean)
    .join(", ")
}

/** For an ungrouped send the number is a channel sequence, not a retry. */
export function retryAttempt(delivery: NotificationDelivery) {
  if (!delivery.runId && !delivery.alertDeliveryId) return
  if (delivery.attempt > 1) return `attempt ${delivery.attempt}`
}

/** The channel log is newest first. Keep each explicit test and each separate
 * firing or recovery, even if several carry the same event name. */
export function latestAttempts(log: NotificationDelivery[]) {
  const seen = new Set<string>()
  return log.filter((delivery) => {
    const key = delivery.runId
      ? `run:${delivery.runId}:${delivery.event}`
      : delivery.alertDeliveryId
        ? `alert:${delivery.alertDeliveryId}`
        : `single:${delivery.id}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
