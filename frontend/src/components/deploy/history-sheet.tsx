"use client"

import type { ReactNode } from "react"
import { GroupRule } from "@/components/choice-row"
import { Panel } from "@/components/panel"
import { RowList, RowsSkeleton } from "@/components/row-list"
import { SidePanel } from "@/components/side-panel"
import { Stale } from "@/components/stale"
import { ErrorState } from "@/components/state"
import { VerbBar, type Verb } from "@/components/verbs"
import type { PollState } from "@/hooks/use-poll"
import { calendarDate } from "@/lib/format"

/** A history opens for reading. Its header can include Pause, Disable or Send test. */
export function HistorySheet({
  name,
  description,
  verbs,
  onClose,
  children,
}: {
  name?: string
  description: string
  verbs?: Verb[]
  onClose: () => void
  children: ReactNode
}) {
  return (
    <SidePanel
      open={name !== undefined}
      onOpenChange={(open) => !open && onClose()}
      title={
        <span className="min-w-0 wrap-anywhere">
          {name === undefined ? "History" : `${name} · history`}
        </span>
      }
      description={description}
      size="md"
      initialFocus="heading"
      actions={
        verbs &&
        verbs.length > 0 && <VerbBar verbs={verbs} menuLabel={`Actions for ${name} in its sheet`} />
      }
    >
      {children}
    </SidePanel>
  )
}

/** Keep the last answer on a failed poll, including its filters and links. */
export function HistoryResults({
  source,
  subject,
  empty,
  children,
}: {
  source: PollState<unknown>
  subject: string
  empty: ReactNode
  children: ReactNode
}) {
  if (source.data === undefined) {
    if (source.error)
      return <ErrorState what={subject} error={source.error} onRetry={source.refresh} />
    if (source.loading) return <RowsSkeleton rows={4} />
  }
  return (
    <>
      <Stale form="strip" error={source.error} subject={subject} onRetry={source.refresh} />
      {empty || children}
    </>
  )
}

export function HistoryGroup({
  label,
  count,
  children,
}: {
  label: string
  count: number
  children: ReactNode
}) {
  return (
    <section className="space-y-2">
      <GroupRule label={label} count={count} />
      {children}
    </section>
  )
}

/** A delivery belongs to a local day. A schedule's runs belong to a firing in its own zone. */
export function DeliveryDays<T>({
  rows,
  timestamp,
  label,
  children,
}: {
  rows: T[]
  timestamp: (row: T) => string
  label: string
  children: (row: T) => ReactNode
}) {
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const today = midnight(new Date())
  const days = new Map<string, T[]>()
  for (const row of rows) {
    const iso = timestamp(row)
    const ago = Math.round((today - midnight(new Date(iso))) / 86_400_000)
    const name = ago === 0 ? "Today" : ago === 1 ? "Yesterday" : calendarDate(iso)
    const day = days.get(name)
    if (day) day.push(row)
    else days.set(name, [row])
  }
  return (
    <Panel plain className="space-y-4">
      {Array.from(days, ([day, members]) => (
        <HistoryGroup key={day} label={day} count={members.length}>
          <RowList reflow aria-label={`${label}, ${day}`}>
            {members.map(children)}
          </RowList>
        </HistoryGroup>
      ))}
    </Panel>
  )
}
