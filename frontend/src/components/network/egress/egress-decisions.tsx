"use client"

import { EmptyState } from "@/components/state"
import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { egressEventReading, type EgressEvent, type EgressGroup } from "@/lib/network/egress"
import { Panel } from "@/components/panel"
import { Disclosure } from "@/components/form"
import { TONE_TEXT } from "@/components/network/egress/marks"

/**
 * The Decisions view: the group's record, newest first, each decision in the
 * words the monitor wrote it and the evidence it was made on behind a quiet
 * disclosure — the routes before and after, every member's measurement, the
 * connections moved, pinned and flushed, and the journal entry.
 */
export function EgressDecisions({ group }: { group: EgressGroup }) {
  if (group.events.length === 0 && !group.decidedAt) {
    return (
      <EmptyState
        title="No decisions yet"
        description="This record shows route choices, holds and simulation results. Enable the group to carry traffic. Automation also requires a passing simulation of this configuration."
      />
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <DecidedLine group={group} />
      {group.events.length > 0 && (
        <Panel framed>
          <ol
            className="flex flex-col divide-y divide-hairline px-5 py-1"
            aria-label={`Decisions of ${group.name}`}
          >
            {group.events.map((event) => (
              <EventRow key={event.id} group={group} event={event} />
            ))}
          </ol>
        </Panel>
      )}
    </div>
  )
}

/**
 * When the route itself was last chosen, and by whom. Not the newest record
 * under it, which may be a hold, a verify or a simulation. The wiring picture
 * said it on the group's node until 0.9.22 (#721); on the identity line it
 * wrapped the facts under the name beside the rail and on a tablet.
 */
function DecidedLine({ group }: { group: EgressGroup }) {
  if (!group.decidedAt) return null
  return (
    <p data-slot="egress-decided" className="text-body text-muted-foreground">
      Its route was last decided{" "}
      <time className="text-foreground" dateTime={group.decidedAt}>
        {relativeTime(group.decidedAt)}
      </time>
      {group.decidedBy ? ` by ${group.decidedBy}` : ""}, at{" "}
      {new Date(group.decidedAt).toLocaleString()}.
    </p>
  )
}

function EventRow({ group, event }: { group: EgressGroup; event: EgressEvent }) {
  const reading = egressEventReading(event)
  const ev = event.evidence
  const hasEvidence = Boolean(
    ev && (ev.members?.length || ev.routeBefore || ev.routeAfter || ev.connections),
  )
  return (
    <li className="flex min-w-0 flex-col gap-1 py-2.5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <time className="numeric text-hint text-muted-foreground" dateTime={event.at}>
          {new Date(event.at).toLocaleString()}
        </time>
        <span className={cn("text-body font-medium", TONE_TEXT[reading.tone])}>
          {reading.label}
        </span>
        {event.actor && <span className="text-hint text-muted-foreground">{event.actor}</span>}
      </div>
      <p className="text-body">{event.reason}</p>
      {hasEvidence && (
        <Disclosure quiet summary="Evidence">
          <dl className="grid gap-x-4 gap-y-1 text-hint sm:grid-cols-[max-content_1fr]">
            {ev?.routeBefore && (
              <>
                <dt className="text-muted-foreground">Before</dt>
                <dd className="font-id">{ev.routeBefore}</dd>
              </>
            )}
            {ev?.routeAfter && (
              <>
                <dt className="text-muted-foreground">After</dt>
                <dd className="font-id">{ev.routeAfter}</dd>
              </>
            )}
            {ev?.members?.map((m) => (
              <MemberEvidence key={m.id} group={group} evidence={m} />
            ))}
            {ev?.connections && (
              <>
                <dt className="text-muted-foreground">Connections</dt>
                <dd>
                  {ev.connections.error
                    ? `Not read: ${ev.connections.error}`
                    : `${ev.connections.read} tracked; ${ev.connections.moved} moved, ${ev.connections.pinned} kept pinned, ${ev.connections.flushed} flushed${ev.connections.spared ? `, ${ev.connections.spared} spared as operator connections` : ""}.`}{" "}
                  <span className="text-muted-foreground">{ev.connections.basis}</span>
                </dd>
              </>
            )}
            {ev?.change && (
              <>
                <dt className="text-muted-foreground">Journal</dt>
                <dd className="font-id">{ev.change}</dd>
              </>
            )}
          </dl>
        </Disclosure>
      )}
    </li>
  )
}

function MemberEvidence({
  group,
  evidence,
}: {
  group: EgressGroup
  evidence: NonNullable<NonNullable<EgressEvent["evidence"]>["members"]>[number]
}) {
  const name = group.members.find((m) => m.id === evidence.id)?.name ?? `member ${evidence.id}`
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd>
        {evidence.state}
        {evidence.total > 0 && ` · ${evidence.ok} of ${evidence.total} probes answered`}
        {evidence.latencyMillis ? ` · ${evidence.latencyMillis.toFixed(1)} ms` : ""}
        {` · loss ${Math.round(evidence.loss)}%`}
        {evidence.why ? ` · ${evidence.why}` : ""}
      </dd>
    </>
  )
}
