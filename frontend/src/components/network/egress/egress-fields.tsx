"use client"

import {
  EGRESS_THRESHOLDS,
  type EgressDraft,
  type EgressProblem,
  type EgressStep,
} from "@/lib/network/egress"
import { IconAction } from "@/components/icon-action"
import { Field, FieldRow, FormNote } from "@/components/form"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Select, SelectItem } from "@/components/ui/select"
import { Plus, Trash } from "@/components/icons"

export function EgressFields({
  draft,
  set,
  step,
  problems,
}: {
  draft: EgressDraft
  set: (patch: Partial<EgressDraft>) => void
  step: EgressStep
  problems: EgressProblem[]
}) {
  const error = (id: string) => problems.find((p) => p.field === id)?.message
  const setMember = (i: number, patch: Partial<EgressDraft["members"][number]>) =>
    set({ members: draft.members.map((m, j) => (j === i ? { ...m, ...patch } : m)) })
  const setProbe = (i: number, patch: Partial<EgressDraft["probes"][number]>) =>
    set({ probes: draft.probes.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  if (step === "members")
    return (
      <>
        <FieldRow>
          <Field label="Name" htmlFor="egress-name" error={error("egress-name")}>
            <Input
              id="egress-name"
              value={draft.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field label="Family" htmlFor="egress-family" error={error("egress-family")}>
            <Select
              value={draft.family}
              onValueChange={(v) => set({ family: v as EgressDraft["family"] })}
              id="egress-family"
              className="w-full"
            >
              <SelectItem value="inet">IPv4</SelectItem>
              <SelectItem value="inet6">IPv6</SelectItem>
            </Select>
          </Field>
        </FieldRow>

        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="sr-only">Members</legend>
          {draft.members.map((m, i) => (
            <div
              key={i}
              className="grid min-w-0 grid-cols-2 gap-3 border-t border-hairline pt-3 @max-3xs/overlay:grid-cols-1 @2xl/overlay:grid-cols-4"
              role="group"
              aria-label={`Member ${i + 1}`}
            >
              <div className="col-span-full flex items-center justify-between gap-2">
                <span className="text-body font-medium">Member {i + 1}</span>
                <IconAction
                  size="icon-sm"
                  variant="ghost"
                  label={`Remove member ${m.name || i + 1}`}
                  disabled={draft.members.length <= 2}
                  onClick={() => set({ members: draft.members.filter((_, j) => j !== i) })}
                >
                  <Trash aria-hidden />
                </IconAction>
              </div>
              <Field label="Name" htmlFor={`egress-m${i}-name`} error={error(`egress-m${i}-name`)}>
                <Input
                  id={`egress-m${i}-name`}
                  placeholder="Device name"
                  value={m.name}
                  onChange={(e) => setMember(i, { name: e.target.value })}
                />
              </Field>
              <Field label="Kind" htmlFor={`egress-m${i}-kind`} error={error(`egress-m${i}-kind`)}>
                <Select
                  value={m.kind}
                  onValueChange={(v) => setMember(i, { kind: v as "gateway" | "tunnel" })}
                  id={`egress-m${i}-kind`}
                  className="w-full"
                >
                  <SelectItem value="gateway">Gateway</SelectItem>
                  <SelectItem value="tunnel">Owned tunnel</SelectItem>
                </Select>
              </Field>
              {m.kind === "gateway" && (
                <Field
                  className="@max-md/overlay:col-span-full"
                  label="Gateway"
                  htmlFor={`egress-m${i}-gw`}
                  error={error(`egress-m${i}-gw`)}
                >
                  <Input
                    id={`egress-m${i}-gw`}
                    className="font-mono"
                    value={m.gateway}
                    onChange={(e) => setMember(i, { gateway: e.target.value })}
                  />
                </Field>
              )}
              <Field
                className="@max-md/overlay:col-span-full"
                label="Device"
                htmlFor={`egress-m${i}-dev`}
                error={error(`egress-m${i}-dev`)}
              >
                <Input
                  id={`egress-m${i}-dev`}
                  className="font-mono"
                  list="egress-devices"
                  value={m.device}
                  onChange={(e) => setMember(i, { device: e.target.value })}
                />
              </Field>
              <Field label="Tier" htmlFor={`egress-m${i}-tier`} error={error(`egress-m${i}-tier`)}>
                <Input
                  id={`egress-m${i}-tier`}
                  inputMode="numeric"
                  value={m.priority}
                  onChange={(e) => setMember(i, { priority: e.target.value })}
                />
              </Field>
              <Field
                label="Weight"
                htmlFor={`egress-m${i}-weight`}
                error={error(`egress-m${i}-weight`)}
              >
                <Input
                  id={`egress-m${i}-weight`}
                  inputMode="numeric"
                  value={m.weight}
                  onChange={(e) => setMember(i, { weight: e.target.value })}
                />
              </Field>
              <div className="col-span-full @2xl/overlay:col-span-2">
                <Field
                  label="Probe source"
                  htmlFor={`egress-m${i}-src`}
                  error={error(`egress-m${i}-src`)}
                  hint="Defaults to the device’s own address"
                >
                  <Input
                    id={`egress-m${i}-src`}
                    className="font-mono"
                    value={m.source}
                    onChange={(e) => setMember(i, { source: e.target.value })}
                  />
                </Field>
              </div>
            </div>
          ))}
          <Button
            size="xs"
            variant="outline"
            className="self-start"
            disabled={draft.members.length >= 8}
            onClick={() =>
              set({
                members: [
                  ...draft.members,
                  {
                    name: "",
                    kind: "gateway",
                    gateway: "",
                    device: "",
                    source: "",
                    priority: String(draft.members.length + 1),
                    weight: "1",
                  },
                ],
              })
            }
          >
            <Plus aria-hidden />
            Add member
          </Button>
          <FormNote>
            The lowest tier with a proven member carries traffic; members of one tier share it by
            weight. A second device is not necessarily an independent upstream.
          </FormNote>
        </fieldset>
      </>
    )
  if (step === "traffic")
    return (
      <>
        <div className="flex min-w-0 flex-col gap-4">
          <Field label="Traffic it carries" htmlFor="egress-policy" error={error("egress-policy")}>
            <Select
              value={draft.policy.kind}
              onValueChange={(v) =>
                set({ policy: { ...draft.policy, kind: v as EgressDraft["policy"]["kind"] } })
              }
              id="egress-policy"
              className="w-full"
            >
              <SelectItem value="all">All default-route traffic</SelectItem>
              <SelectItem value="selector">Source or destination</SelectItem>
              <SelectItem value="rule">Mark or interface</SelectItem>
            </Select>
          </Field>
          {draft.policy.kind === "selector" && (
            <FieldRow>
              <Field label="From" htmlFor="egress-from" error={error("egress-from")}>
                <Input
                  id="egress-from"
                  className="font-mono"
                  placeholder="10.8.0.0/24"
                  value={draft.policy.from}
                  onChange={(e) => set({ policy: { ...draft.policy, from: e.target.value } })}
                />
              </Field>
              <Field label="To" htmlFor="egress-to" error={error("egress-to")}>
                <Input
                  id="egress-to"
                  className="font-mono"
                  value={draft.policy.to}
                  onChange={(e) => set({ policy: { ...draft.policy, to: e.target.value } })}
                />
              </Field>
            </FieldRow>
          )}
          {draft.policy.kind === "rule" && (
            <FieldRow>
              <Field
                label="Packet mark"
                htmlFor="egress-mark"
                error={error("egress-mark")}
                hint="Outside 0x7f00"
              >
                <Input
                  id="egress-mark"
                  className="font-mono"
                  placeholder="0x10000/0xff0000"
                  value={draft.policy.fwmark}
                  onChange={(e) => set({ policy: { ...draft.policy, fwmark: e.target.value } })}
                />
              </Field>
              <Field label="Arriving on" htmlFor="egress-iif" error={error("egress-iif")}>
                <Input
                  id="egress-iif"
                  className="font-mono"
                  list="egress-devices"
                  value={draft.policy.iif}
                  onChange={(e) => set({ policy: { ...draft.policy, iif: e.target.value } })}
                />
              </Field>
            </FieldRow>
          )}
        </div>

        <Field
          label="Protected operator addresses"
          htmlFor="egress-protected"
          error={error("egress-protected")}
          hint="These destinations stay on the main table. Enter up to four addresses or networks, separated by commas. Enabling adds your address if this group would carry it."
        >
          <Input
            id="egress-protected"
            className="font-mono"
            value={draft.protected}
            onChange={(e) => set({ protected: e.target.value })}
          />
        </Field>
      </>
    )
  return (
    <>
      {step === "probes" ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="sr-only">Probes</legend>
          {draft.probes.map((p, i) => (
            <div
              key={i}
              role="group"
              aria-label={`Probe ${i + 1}`}
              className="grid min-w-0 gap-3 border-b border-hairline pb-3 @lg/overlay:grid-cols-2"
            >
              <div className="col-span-full flex items-center justify-between gap-2">
                <span className="text-body font-medium">Probe {i + 1}</span>
                <IconAction
                  size="icon-sm"
                  variant="ghost"
                  label={`Remove probe ${i + 1}`}
                  disabled={draft.probes.length <= 1}
                  onClick={() => set({ probes: draft.probes.filter((_, j) => j !== i) })}
                >
                  <Trash aria-hidden />
                </IconAction>
              </div>
              <Field label="Kind" htmlFor={`egress-p${i}-kind`} error={error(`egress-p${i}-kind`)}>
                <Select
                  value={p.kind}
                  onValueChange={(v) => setProbe(i, { kind: v as "icmp" | "tcp" | "dns" })}
                  id={`egress-p${i}-kind`}
                  className="w-full"
                >
                  <SelectItem value="icmp">ICMP echo</SelectItem>
                  <SelectItem value="tcp">TCP connect</SelectItem>
                  <SelectItem value="dns">DNS answer</SelectItem>
                </Select>
              </Field>
              <Field
                label="Target"
                htmlFor={`egress-p${i}-target`}
                error={error(`egress-p${i}-target`)}
              >
                <Input
                  id={`egress-p${i}-target`}
                  className="font-mono"
                  placeholder={draft.family === "inet6" ? "2606:4700:4700::1111" : "1.1.1.1"}
                  value={p.target}
                  onChange={(e) => setProbe(i, { target: e.target.value })}
                />
              </Field>
              {p.kind !== "icmp" && (
                <Field
                  label="Port"
                  htmlFor={`egress-p${i}-port`}
                  error={error(`egress-p${i}-port`)}
                >
                  <Input
                    id={`egress-p${i}-port`}
                    inputMode="numeric"
                    placeholder={p.kind === "dns" ? "53" : p.kind === "tcp" ? "443" : ""}
                    value={p.port}
                    onChange={(e) => setProbe(i, { port: e.target.value })}
                  />
                </Field>
              )}
              {p.kind === "dns" && (
                <Field
                  label="Question"
                  htmlFor={`egress-p${i}-name`}
                  error={error(`egress-p${i}-name`)}
                >
                  <Input
                    id={`egress-p${i}-name`}
                    className="font-mono"
                    placeholder="the root"
                    value={p.name}
                    onChange={(e) => setProbe(i, { name: e.target.value })}
                  />
                </Field>
              )}
            </div>
          ))}
          <Button
            size="xs"
            variant="outline"
            className="self-start"
            disabled={draft.probes.length >= 4}
            onClick={() =>
              set({ probes: [...draft.probes, { kind: "icmp", target: "", port: "", name: "" }] })
            }
          >
            <Plus aria-hidden />
            Add probe
          </Button>
          <FormNote>
            Literal addresses only. Every member is measured against every target through its own
            mark, source address and device, whether or not it carries traffic.
          </FormNote>
        </fieldset>
      ) : (
        <>
          <FieldRow>
            <Field label="Failback" htmlFor="egress-failback" error={error("egress-failback")}>
              <Select
                value={draft.failback}
                onValueChange={(v) => set({ failback: v as EgressDraft["failback"] })}
                id="egress-failback"
                className="w-full"
              >
                <SelectItem value="automatic">After stable recovery</SelectItem>
                <SelectItem value="manual">By hand</SelectItem>
              </Select>
            </Field>
            <Field
              label="Connections of a failed member"
              htmlFor="egress-connections"
              error={error("egress-connections")}
            >
              <Select
                value={draft.connections}
                onValueChange={(v) => set({ connections: v as EgressDraft["connections"] })}
                id="egress-connections"
                className="w-full"
              >
                <SelectItem value="flush">Flush to reconnect</SelectItem>
                <SelectItem value="keep">Keep until recovery or timeout</SelectItem>
              </Select>
            </Field>
          </FieldRow>
          <label className="flex items-center gap-3 text-body">
            <Switch
              id="egress-sticky"
              checked={draft.sticky}
              onCheckedChange={(sticky) =>
                set({ sticky, connections: sticky ? "flush" : draft.connections })
              }
              aria-label="Sticky connections"
            />
            Keep each connection on the member it started on while that member is up
          </label>
          {error("egress-sticky") && (
            <p role="alert" className="text-hint text-destructive">
              {error("egress-sticky")}
            </p>
          )}
        </>
      )}
      <fieldset className="grid min-w-0 gap-3 @xs/overlay:grid-cols-2 @2xl/overlay:grid-cols-3">
        <legend className="mb-2 text-body font-medium">
          {step === "probes" ? "Measurements" : "Switch thresholds"}
        </legend>
        {EGRESS_THRESHOLDS.filter((t) => t.step === step).map((t) => (
          <Field
            key={t.key}
            label={t.label}
            htmlFor={`egress-t-${t.key}`}
            error={error(`egress-t-${t.key}`)}
            hint={`${t.min} to ${t.max}`}
          >
            <Input
              id={`egress-t-${t.key}`}
              inputMode="numeric"
              value={draft.thresholds[t.key]}
              onChange={(e) =>
                set({ thresholds: { ...draft.thresholds, [t.key]: e.target.value } })
              }
            />
          </Field>
        ))}
      </fieldset>
    </>
  )
}
