"use client"

import { FlowPanelHeader } from "@/components/flow"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/state"
import {
  egressHop,
  egressNetwork,
  egressPolicySummary,
  egressRequestFromDraft,
  type EgressDraft,
  type EgressStep,
} from "@/lib/network/egress"

/** Show exactly the active fields, including the server's defaults for unnamed members and probe ports. */
export function EgressReview({
  draft,
  editing,
  busy,
  change,
}: {
  draft: EgressDraft
  editing: boolean
  busy: boolean
  change: (step: EgressStep) => void
}) {
  const group = egressRequestFromDraft(draft)
  const policy = {
    ...group.policy,
    from: egressNetwork(group.policy.from),
    to: egressNetwork(group.policy.to),
  }
  const protectedNetworks = [...new Set(group.protected.map(egressNetwork))]
  const t = group.thresholds
  const heading = (step: EgressStep, title: string) => (
    <FlowPanelHeader
      title={title}
      className="p-0"
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => change(step)}
          aria-label={`Edit ${title.toLowerCase()}`}
        >
          Edit
        </Button>
      }
    />
  )
  return (
    <div className="flex min-w-0 flex-col gap-4 text-body wrap-anywhere">
      <Notice
        tone={editing ? "warning" : "default"}
        title={`${group.name} · ${group.family === "inet6" ? "IPv6" : "IPv4"}`}
      >
        {editing
          ? "A changed configuration needs a new passing simulation before automation can resume."
          : "Creating this group starts probes on every member. Traffic stays on its current route until you enable the group."}
      </Notice>
      <section className="space-y-2">
        {heading("members", "Members")}
        <ul className="space-y-2">
          {group.members.map((member, i) => (
            <li key={i}>
              <span className="font-medium">{member.name || member.device}</span>{" "}
              <span className="font-mono">{egressHop(member)}</span>
              <p className="text-hint text-muted-foreground">
                Tier {member.priority} · weight {member.weight} · probes from{" "}
                {member.source || "device address"}
              </p>
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-2 border-t border-hairline pt-3">
        {heading("traffic", "Traffic")}
        <p>{egressPolicySummary(policy)}.</p>
        <p>
          {protectedNetworks.length ? (
            <>
              Protected on the main table ·{" "}
              <span className="font-mono">{protectedNetworks.join(", ")}</span>
            </>
          ) : (
            "No extra protected addresses."
          )}
        </p>
        <p className="text-hint text-muted-foreground">
          Enabling adds your address if this group would carry it.
        </p>
      </section>
      <section className="space-y-2 border-t border-hairline pt-3">
        {heading("probes", "Probes")}
        <ul className="space-y-1">
          {group.probes.map((probe, i) => (
            <li key={i}>
              {probe.kind.toUpperCase()} · <span className="font-mono">{probe.target}</span>
              {probe.kind !== "icmp" && (
                <> · port {probe.port ?? (probe.kind === "dns" ? 53 : 443)}</>
              )}
              {probe.kind === "dns" && <> · question {probe.name || "the root"}</>}
            </li>
          ))}
        </ul>
        <p>
          Every {t.intervalSeconds} s · timeout {t.timeoutMillis} ms · median latency threshold{" "}
          {t.latencyMillis} ms · loss threshold {t.lossPercent}% over {t.window} samples
        </p>
      </section>
      <section className="space-y-2 border-t border-hairline pt-3">
        {heading("recovery", "Recovery")}
        <p>
          Down after {t.failAfter} consecutive bad samples. Up after {t.recoverAfter} consecutive
          good samples.
        </p>
        <p>
          {group.failback === "manual"
            ? "Manual failback."
            : `Automatic failback after ${t.stableSeconds} s of stability.`}{" "}
          Hold {t.holdSeconds} s between switches unless failing over.
        </p>
        <p>
          {group.sticky ? "Sticky connections. " : "No connection pinning. "}
          {group.connections === "flush"
            ? "Flush failed connections so clients reconnect."
            : "Keep failed connections until recovery or timeout."}
        </p>
      </section>
    </div>
  )
}
