"use client"

import { HistoryRow, NothingTold, type AlertEventView } from "@/components/alerts/alert-parts"
import { KindTile, PAIRED_HEAD } from "@/components/alerts/kit"
import { isAlertKind, type AlertKinds } from "@/components/alerts/kinds"
import { Bell } from "@/components/icons"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * History outlives a rule and sometimes its kind. Preserve the server's name
 * and order when the current table can no longer supply a tile for an event.
 */
export function AlertHistory<
  K extends string,
  E extends AlertEventView & { id: number; ruleId: number; kind: string },
>({
  kinds,
  engine,
  events,
  count,
  rules,
  waiting,
  firing,
}: {
  kinds: AlertKinds<K>
  engine?: string
  events: E[]
  count: number
  rules: { id: number }[]
  waiting?: boolean
  firing: (event: E) => boolean
}) {
  return (
    <Panel data-slot="alert-history" aria-label="Recently told">
      <PanelHeader
        title="Recently told"
        className={PAIRED_HEAD}
        count={count > 0 && `newest ${count}`}
      />
      <PanelBody>
        {waiting ? (
          <Skeleton className="h-28 rounded-group" />
        ) : events.length === 0 ? (
          <NothingTold />
        ) : (
          <ul aria-label="Alert history" className="animate-rise divide-y divide-hairline">
            {events.map((event) => {
              const kind = isAlertKind(kinds, event.kind) ? event.kind : undefined
              return (
                <HistoryRow
                  key={event.id}
                  event={event}
                  firing={firing(event)}
                  kindLabel={kind ? kinds.kinds[kind].label : event.kind}
                  tile={
                    kind ? (
                      <KindTile kinds={kinds} kind={kind} engine={engine} size="sm" />
                    ) : (
                      <ProductLogo size="sm" fallback={Bell} />
                    )
                  }
                  ruleGone={!rules.some((rule) => rule.id === event.ruleId)}
                />
              )
            })}
          </ul>
        )}
      </PanelBody>
    </Panel>
  )
}
