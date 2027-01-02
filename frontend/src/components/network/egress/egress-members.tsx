"use client"

import { TONE_DOT } from "@/components/tone"
import { Detail, DetailList } from "@/components/detail-list"
import { Explain } from "@/components/explain"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  egressDuration,
  egressHop,
  egressMemberReading,
  type EgressGroup,
  type EgressMemberView,
  type EgressPoint,
} from "@/lib/network/egress"
import { Panel, PanelBody } from "@/components/panel"
import { GroupSection } from "@/components/network/group-section"
import { Status } from "@/components/status-dot"
import { Notice } from "@/components/state"
import { Tag } from "@/components/tag"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

import { egressAdvice } from "@/components/network/egress/reading"

/** The strip holds at most this many samples, however long the loss window. */
const STRIP = 30

/**
 * The Members view: every member measured through its own mark, source and
 * device. The most recent probe can fail while the member is still up.
 * Keep those readings separate, with thresholds beside the cadence.
 *
 * The table had a sixth column, the mark, table and probe source, under a
 * second line of path and tier in the first: two lines a row, and cut off at
 * Round trip on a phone. Those are a member's fixed identity, not a reading
 * compared down the page, so they are the list under the table.
 */
export function EgressMembers({ group }: { group: EgressGroup }) {
  const advice = egressAdvice(group, group.advice)
  const samples = Math.min(STRIP, group.thresholds.window * 6)
  return (
    <div className="@container/members flex min-w-0 flex-col gap-6">
      {advice && (
        <Notice tone={group.advice?.action === "hold" ? "default" : "warning"} title="Advice">
          {advice}
        </Notice>
      )}
      {/* The tab is already called Members: its first line says how they
          are measured, and the table follows with no second title over it. */}
      <div className="flex min-w-0 flex-col gap-2 pointer-coarse:gap-3.5">
        <div className="flex items-center gap-2 text-hint text-muted-foreground">
          <span className="numeric">
            Measured every {egressDuration(group.thresholds.intervalSeconds)} · group table{" "}
            {group.table}
          </span>
          <FailoverHelp group={group} />
        </div>
        <Panel framed>
          <PanelBody flush>
            <Table
              aria-label={`Members of ${group.name}`}
              containerClassName="@max-3xl/members:hidden"
            >
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>Last probe</TableHead>
                  <TableHead className="text-right">Round trip</TableHead>
                  <TableHead className="text-right">Loss</TableHead>
                  <TableHead>Last {samples} samples</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {group.members.map((m) => (
                  <MemberRow key={m.id} group={group} member={m} samples={samples} />
                ))}
              </TableBody>
            </Table>
            <ul
              aria-label={`Members of ${group.name}`}
              className="divide-y divide-hairline @3xl/members:hidden"
            >
              {group.members.map((m) => (
                <MemberItem key={m.id} group={group} member={m} samples={samples} />
              ))}
            </ul>
          </PanelBody>
        </Panel>
      </div>
      <Readiness group={group} />
      <Bindings group={group} />
      <ProbeSettings group={group} />
    </div>
  )
}

/** The monitor scores the whole round. A single target can fail in a passing round. */
function LastProbe({ member, children }: { member: EgressMemberView; children?: React.ReactNode }) {
  const last = member.last
  const reason =
    last?.why ||
    last?.probes
      .filter((probe) => !probe.ok)
      .map((probe) => `${probe.kind} ${probe.target}: ${probe.error || "no answer"}`)
      .join("; ")
  return (
    <span className="flex min-w-0 items-center gap-2 text-hint text-muted-foreground @max-3xs/members:flex-wrap">
      <span className="shrink-0 @3xl/members:hidden">Last probe</span>
      <span className={cn("shrink-0 font-medium", last && !last.good && "text-destructive")}>
        {last ? (last.good ? "Passed" : "Failed") : "No sample"}
      </span>
      {children}
      {reason && (
        <Explain
          face="term"
          label={`Last probe for ${member.name}`}
          entry={{ title: `Last probe for ${member.name}`, body: reason }}
          className="min-w-0 text-left @max-3xs/members:max-w-full"
          contentClassName="break-words whitespace-normal"
        >
          <span className="block truncate">{reason}</span>
        </Explain>
      )}
    </span>
  )
}

function MemberRow({
  group,
  member,
  samples,
}: {
  group: EgressGroup
  member: EgressMemberView
  samples: number
}) {
  const state = egressMemberReading(member)
  const last = member.last
  return (
    <TableRow aria-label={`Member ${member.name}`} className="h-12">
      <TableCell>
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium">{member.name}</span>
          <CarryingTag group={group} member={member} />
        </span>
      </TableCell>
      <TableCell>
        <Status tone={TONE_DOT[state.tone]} label={state.label} />
      </TableCell>
      <TableCell className="w-full max-w-0 min-w-28">
        <LastProbe member={member} />
      </TableCell>
      <TableCell className="numeric text-right whitespace-nowrap">
        {last?.latencyMillis !== undefined ? `${last.latencyMillis.toFixed(1)} ms` : "—"}
      </TableCell>
      <TableCell
        className={cn(
          "numeric text-right",
          last && last.loss > group.thresholds.lossPercent && "text-destructive",
        )}
      >
        {last ? `${Math.round(last.loss)}%` : "—"}
      </TableCell>
      <TableCell>
        <SampleStrip points={member.history.slice(-samples)} />
      </TableCell>
    </TableRow>
  )
}

/** A phone's two lines reflow at large type so the probe explanation stays in reach. */
function MemberItem({
  group,
  member,
  samples,
}: {
  group: EgressGroup
  member: EgressMemberView
  samples: number
}) {
  const state = egressMemberReading(member)
  const last = member.last
  return (
    <li
      aria-label={`Member ${member.name}`}
      className="flex h-16 min-w-0 flex-col justify-center gap-1 px-5 @max-3xs/members:h-auto @max-3xs/members:min-h-32 @max-3xs/members:py-1.5"
    >
      <span className="flex min-w-0 items-center gap-2 @max-3xs/members:flex-wrap">
        <span className="truncate text-body font-medium">{member.name}</span>
        <CarryingTag group={group} member={member} />
        <Status tone={TONE_DOT[state.tone]} label={state.label} />
        <span className="ml-auto shrink-0">
          <SampleStrip points={member.history.slice(-Math.min(samples, 16))} />
        </span>
      </span>
      <LastProbe member={member}>
        {last?.latencyMillis !== undefined && (
          <span className="numeric shrink-0">{last.latencyMillis.toFixed(1)} ms</span>
        )}
        {last && (
          <span
            className={cn(
              "numeric shrink-0",
              last.loss > group.thresholds.lossPercent && "text-destructive",
            )}
          >
            {Math.round(last.loss)}% loss
          </span>
        )}
      </LastProbe>
    </li>
  )
}

/** The member the group routes through; only "decided" while the group is off. */
function CarryingTag({ group, member }: { group: EgressGroup; member: EgressMemberView }) {
  if (!member.active) return null
  return group.enabled ? <Tag tone="success">carrying</Tag> : <Tag>decided</Tag>
}

/**
 * What each member is bound to: its path and tier, the mark its probes and
 * pinned connections carry, its own table and the address its probes leave
 * from. One line a member, in mono, because they are the kernel's literals.
 */
function Bindings({ group }: { group: EgressGroup }) {
  return (
    <GroupSection title="Bound to">
      <ul aria-label="What each member is bound to" className="divide-y divide-hairline">
        {group.members.map((m) => (
          <li
            key={m.id}
            className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 py-2 first:pt-0 last:pb-0"
          >
            <span className="w-32 shrink-0 truncate text-body font-medium">{m.name}</span>
            <span className="min-w-0 font-id text-hint break-words text-muted-foreground">
              {/* The dot stays with the word before it, so no line starts with one. */}
              {[
                egressHop(m),
                `tier ${m.priority}`,
                m.weight > 1 && `weight ${m.weight}`,
                `mark ${m.mark}`,
                `table ${m.table}`,
                m.probeSource && `from ${m.probeSource}`,
              ]
                .filter(Boolean)
                .join("\u00a0· ")}
            </span>
          </li>
        ))}
      </ul>
    </GroupSection>
  )
}

/** One cell per sample: filled when good, washed red when not. */
function SampleStrip({ points }: { points: EgressPoint[] }) {
  if (points.length === 0) return <span className="text-hint text-muted-foreground">none yet</span>
  const good = points.filter((p) => p.good).length
  return (
    <span
      role="img"
      aria-label={`${good} of ${points.length} recent samples good`}
      className="flex h-4 items-end gap-px"
    >
      {points.map((p) => (
        <span
          key={p.at}
          title={`${new Date(p.at).toLocaleTimeString()} · ${p.good ? "good" : "bad"}${p.latencyMillis !== undefined ? ` · ${p.latencyMillis.toFixed(1)} ms` : ""} · loss ${Math.round(p.loss)}%`}
          className={cn("h-full w-1 rounded-xs", p.good ? "bg-success/70" : "bg-destructive/80")}
        />
      ))}
    </span>
  )
}

function Readiness({ group }: { group: EgressGroup }) {
  const problems = group.readiness.filter((f) => f.level !== "ok")
  // Nothing in the way is no news: the members' table already says each is
  // up. Only what stands before relying on the paths is said.
  if (problems.length === 0) return null
  return (
    <Notice
      tone={problems.some((f) => f.level === "error") ? "danger" : "warning"}
      title="Before relying on these paths"
    >
      <ul className="list-disc space-y-1 pl-4">
        {problems.map((f) => (
          <li key={f.text}>{f.text}</li>
        ))}
      </ul>
    </Notice>
  )
}

function FailoverHelp({ group }: { group: EgressGroup }) {
  const t = group.thresholds
  return (
    <Explain
      glyph="question"
      label="How failover works"
      layout="control"
      side="bottom"
      entry={{
        title: "How failover works",
        body: (
          <div className="space-y-2">
            <p>
              A member goes down after {plural(t.failAfter, "consecutive bad sample")}. A sample is
              bad if no probe answers within {t.timeoutMillis} ms, the median round trip exceeds{" "}
              {t.latencyMillis} ms, or loss exceeds {t.lossPercent}% over the last{" "}
              {plural(t.window, "sample")}.
            </p>
            <p>
              It comes back up after {plural(t.recoverAfter, "consecutive good sample")}.{" "}
              {group.failback === "manual"
                ? "Failback is manual."
                : `Failback requires ${egressDuration(t.stableSeconds)} of stable recovery.`}
            </p>
            <p>
              The hold between switches is {egressDuration(t.holdSeconds)}. Failover can skip the
              hold.
            </p>
          </div>
        ),
      }}
    />
  )
}

/** Keep targets and the effect of a switch visible beside the member bindings. */
function ProbeSettings({ group }: { group: EgressGroup }) {
  return (
    <GroupSection aria-label="Probes and connections" title="Probes and connections">
      <DetailList size="body" stackOnNarrow>
        <Detail label="Targets" mono className="break-words">
          {group.probes
            .map(
              (p) =>
                `${p.kind} ${p.target}${p.port ? `:${p.port}` : ""}${p.name ? ` ${p.name}` : ""}`,
            )
            .join(", ") || "none"}
        </Detail>
        <Detail label="On a switch">
          {group.sticky && "Pinned connections stay on their member while it is up. "}
          Connections that move are {group.connections === "keep" ? "kept" : "flushed"}.
        </Detail>
        {Boolean(group.protected?.length) && (
          <Detail label="Never moved" mono className="break-words">
            {group.protected?.join(", ")}
          </Detail>
        )}
      </DetailList>
    </GroupSection>
  )
}
