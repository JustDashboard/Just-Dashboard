"use client"

import { useState } from "react"
import { ApiError, del, post, put } from "@/lib/api"
import type { CurrentRow } from "@/lib/current-row"
import { notify } from "@/lib/toast"
import type { EntryFlow, GatewayForward, NetworkLink } from "@/lib/types"
import { cn } from "@/lib/utils"
import {
  ChoiceCard,
  ChoiceField,
  ChoiceCardHint,
  ChoiceCardTitle,
  ChoiceGrid,
} from "@/components/choice-card"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Field, FieldRow } from "@/components/form"
import {
  GatewayAddress,
  GatewayDevice,
  GatewayEditor,
  GatewayEffect,
} from "@/components/network/gateway/editor"
import { Notice } from "@/components/state"
import { Tag } from "@/components/tag"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Segments } from "@/components/segments"
import { Endpoint, Port, TargetLogo } from "@/components/network/gateway/marks"
import { ImpactList, useGatewayPreview } from "@/components/network/gateway/impacts"
import { flowOf } from "@/components/network/gateway/evidence"
import {
  EntryEvidence,
  ForwardingOff,
  forwardingFamily,
} from "@/components/network/gateway/notices"
import { ForwardReadiness } from "@/components/network/gateway/readiness"
import {
  checkGatewayEntry,
  forwardFacts,
  forwardRequest,
  forwardTitle,
  hostPort,
  splitList,
  translationEffect,
  targetPortOf,
  type ForwardRequest,
} from "@/components/network/gateway/reading"
import { useAuth } from "@/hooks/use-auth"
import { useNetworkColumns } from "@/components/network/use-network-columns"

const ANY = "__any"

/** The column every row keeps for its state word, so the words start on one edge. */
export const STATE_COLUMN = "w-44"

/**
 * Every forward as a lit card that opens its editor: what it passes on and
 * to where over its facts, then in columns of their own its state as a dot
 * and a word and the switch that puts it in force. A
 * forward is *taken* (pressed to change), so each is a `ChoiceRow` (§16);
 * the state word and the switch inside it are controls of their own and do
 * not open the row.
 *
 * The state word is the worst thing known about the forward (`entryState`):
 * what is installed, what the host's other chains would do to its traffic as
 * modelled, what was measured from outside. It was a tag after the name on
 * some rows and a line in a block of prose at the top of the page; behind it
 * is that evidence, for this forward alone. On a phone the state and any
 * drift warning share the second line. The counters live in the editor.
 *
 * Switching one off is destructive (the port stops answering), so it asks
 * first; switching it on does not. The switch is drawn only for an account
 * that can move it.
 */
export function ForwardList({
  forwards,
  flows,
  writable = true,
  current,
  onOpen,
  onChanged,
}: {
  forwards: GatewayForward[]
  /** Each enabled entry's flow as modelled, from the gateway's read. */
  flows?: EntryFlow[]
  writable?: boolean
  /** The forward as the server has it now: a switch saves the whole of it. */
  current: CurrentRow<GatewayForward>
  onOpen: (forward: GatewayForward) => void
  onChanged: () => void
}) {
  const { confirm, dialog } = useConfirm({ refresh: onChanged })
  const { can } = useAuth()
  const { ref, wide } = useNetworkColumns("md")
  const [busy, setBusy] = useState<number>()
  const setEnabled = async (f: GatewayForward, enabled: boolean) => {
    setBusy(f.id)
    try {
      await put(`/network/gateway/forwards/${f.id}`, forwardRequest(await current(f), enabled))
      notify.success(enabled ? `${forwardTitle(f)} is on` : `${forwardTitle(f)} is off`)
      onChanged()
    } catch (err) {
      notify.error(`${forwardTitle(f)} was not changed`, err)
    } finally {
      setBusy(undefined)
    }
  }
  const toggle = (f: GatewayForward, enabled: boolean) => {
    if (enabled) return void setEnabled(f, true)
    confirm({
      title: `Switch off ${forwardTitle(f)}`,
      confirmLabel: "Switch off",
      description: (
        <p>
          Port {f.ports} stops being passed on to {hostPort(f.target, targetPortOf(f))} until it is
          switched on again. The forward is kept.
        </p>
      ),
      action: async () => {
        await put(`/network/gateway/forwards/${f.id}`, forwardRequest(await current(f), false))
        notify.success(`${forwardTitle(f)} is off`)
        onChanged()
      },
    })
  }
  return (
    <>
      <ChoiceList ref={ref}>
        {forwards.map((f, index) => {
          // Turning one on is an administrator's; turning one off is destructive.
          const movable = writable && can("system.admin") && (!f.enabled || can("destructive"))
          const state = (
            <EntryEvidence
              name={forwardTitle(f)}
              enabled={f.enabled}
              readiness={f.readiness}
              flow={flowOf(flows, "forward", f.id)}
            />
          )
          return (
            <ChoiceRow
              key={f.id}
              index={index}
              leading={<TargetLogo ports={f.ports} targetPort={f.targetPort} />}
              title={
                <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
                  <span className={f.enabled ? undefined : "text-muted-foreground"}>
                    <Port port={f.ports} /> <span className="text-muted-foreground">→</span>{" "}
                    <Endpoint address={f.target} port={targetPortOf(f)} />
                  </span>
                  {wide && f.decision?.drift && <Tag tone="warning">auto decision drifted</Tag>}
                </span>
              }
              verb={`Edit ${forwardTitle(f)}`}
              description={forwardFacts(f, !wide).join(" · ")}
              trailing={
                <span className="flex items-center gap-4">
                  {wide && <span className={cn("flex min-w-0", STATE_COLUMN)}>{state}</span>}
                  {movable ? (
                    <Switch
                      checked={f.enabled}
                      disabled={busy === f.id}
                      onCheckedChange={(next) => toggle(f, next)}
                      aria-label={`${forwardTitle(f)} in force`}
                    />
                  ) : (
                    // The switch's place, where other rows of the list have
                    // one, so the columns before it line up.
                    wide && writable && can("system.admin") && <span aria-hidden className="w-10" />
                  )}
                </span>
              }
              onSelect={() => onOpen(f)}
            >
              {!wide && (
                <span className="flex min-w-0 flex-wrap items-center gap-2 pl-11 @max-3xs/choice:pl-0">
                  {state}
                  {f.decision?.drift && <Tag tone="warning">drifted</Tag>}
                </span>
              )}
            </ChoiceRow>
          )
        })}
      </ChoiceList>
      {dialog}
    </>
  )
}

const SOURCE_NAT: {
  value: GatewayForward["sourceNat"]
  title: string
  hint: string
}[] = [
  {
    value: "auto",
    title: "Auto — recommended",
    hint: "Keeps the visitor's address wherever the replies can find their way back.",
  },
  {
    value: "always",
    title: "Always",
    hint: "The target sees this server, never the visitor.",
  },
  {
    value: "never",
    title: "Never",
    hint: "The target sees the visitor, and must answer through this server.",
  },
]

const PROTOCOLS = [
  { value: "both", label: "TCP and UDP" },
  { value: "tcp", label: "TCP" },
  { value: "udp", label: "UDP" },
] as const

/**
 * The editor for one forward, as a sheet: a new one, or the one pressed.
 *
 * It says before it is asked that a forward admits its own traffic — the
 * connections it translates are marked and accepted in the firewall's forward
 * and input chains (and Docker's), so the reader does not go and add a rule
 * for it, and the sources field is the only filter it has. A refusal is drawn
 * where the form is: the guard's sentence, and for "forwarding is off" the
 * switch that fixes it, after which the preview runs again.
 */
export function ForwardSheet({
  forward,
  current,
  links,
  writable,
  onOpenChange,
  onSaved,
}: {
  /** The forward being edited; none is a new one. */
  forward?: GatewayForward
  current: CurrentRow<GatewayForward>
  links: NetworkLink[]
  writable: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const { confirm, dialog } = useConfirm()
  const [name, setName] = useState(forward?.name ?? "")
  const [protocol, setProtocol] = useState<GatewayForward["protocol"]>(forward?.protocol ?? "both")
  const [device, setDevice] = useState(forward?.interface || ANY)
  const [ports, setPorts] = useState(forward?.ports ?? "")
  const [target, setTarget] = useState(forward?.target ?? "")
  const [targetPort, setTargetPort] = useState(forward?.targetPort ?? "")
  const [sourceNat, setSourceNat] = useState<GatewayForward["sourceNat"]>(
    forward?.sourceNat ?? "auto",
  )
  const [sources, setSources] = useState(forward?.sources.join(", ") ?? "")
  const [saving, setSaving] = useState<"save" | "decide">()
  const busy = saving !== undefined
  const saved = forward && forwardRequest(forward)
  const body: ForwardRequest = {
    name: name.trim(),
    protocol,
    interface: device === ANY ? "" : device,
    ports: ports.trim(),
    target: target.trim(),
    targetPort: targetPort.trim(),
    sourceNat,
    sources: splitList(sources),
  }
  const ready = body.name && body.ports && body.target
  const review = useGatewayPreview(
    ready && writable ? { kind: "forward", id: forward?.id ?? 0, forward: body } : undefined,
  )
  const error = review.saveError
  const family = forwardingFamily(error, review.preview)
  const canSave = review.canSave && !family
  // Decide again writes the saved forward, so only its own preview can enable it.
  const unchanged = saved && JSON.stringify(saved) === JSON.stringify(body)
  const submit = async (action: "save" | "decide" = "save") => {
    if (!canSave || busy || (action === "decide" && !unchanged)) return
    setSaving(action)
    review.setSaveError(undefined)
    try {
      if (forward) {
        checkGatewayEntry(forward, await current(forward), forwardRequest)
        await put(`/network/gateway/forwards/${forward.id}`, body)
      } else await post("/network/gateway/forwards", body)
      if (action === "decide" && forward) {
        notify.success(`${forwardTitle(forward)} re-decided`)
        review.retry()
      } else {
        notify.success(forward ? "Forward saved" : "Forward made", {
          description: "It is made again at every boot.",
        })
        onOpenChange(false)
      }
      onSaved()
    } catch (err) {
      review.setSaveError(err)
    } finally {
      setSaving(undefined)
    }
  }
  const remove = () => {
    if (!forward) return
    confirm({
      title: `Remove ${forwardTitle(forward)}`,
      confirmLabel: "Remove",
      description: (
        <p>
          Port {forward.ports} stops being passed on to{" "}
          {hostPort(forward.target, targetPortOf(forward))} and the forward is forgotten.
        </p>
      ),
      action: async () => {
        checkGatewayEntry(forward, await current(forward), forwardRequest)
        await del(`/network/gateway/forwards/${forward.id}`)
        notify.success("Forward removed")
        onOpenChange(false)
        onSaved()
      },
    })
  }

  const message = error instanceof ApiError || error instanceof Error ? error.message : undefined
  // The field a refusal is about, when the server named one.
  const refused = (field: string) =>
    error instanceof ApiError && error.field === field ? error.message : undefined
  return (
    <>
      <GatewayEditor
        id="forward-form"
        size="md"
        title={
          forward ? <span className="font-id">{forwardTitle(forward)}</span> : "Forward a port"
        }
        description="Pass a public port on to an address inside or beyond this server"
        verb={forward ? "Save forward" : "Forward port"}
        entry={forward}
        remove={remove}
        writable={writable}
        canSave={canSave}
        busy={busy}
        onClose={() => onOpenChange(false)}
        onSubmit={submit}
      >
        <FieldRow>
          <Field
            label="Name"
            htmlFor="forward-name"
            hint="What it is for: Website, Minecraft"
            error={refused("name")}
          >
            <Input
              id="forward-name"
              value={name}
              placeholder="Website"
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label="Protocol">
            <Segments
              label="Protocol"
              value={protocol}
              options={[...PROTOCOLS]}
              onChange={setProtocol}
              fill
              scrollable
            />
          </Field>
        </FieldRow>
        <FieldRow>
          <GatewayDevice
            label="Arrive on"
            id="forward-device"
            hint="The device the visitor reaches this server through"
            error={refused("interface")}
            links={links}
            value={device}
            onChange={setDevice}
            any={ANY}
          />
          <Field
            label="Public port"
            htmlFor="forward-ports"
            hint="One port, or a range like 8000-8010"
            error={refused("ports")}
          >
            <Input
              id="forward-ports"
              value={ports}
              inputMode="numeric"
              placeholder="8080"
              onChange={(event) => setPorts(event.target.value)}
              className="font-id"
              autoComplete="off"
            />
          </Field>
        </FieldRow>
        <FieldRow>
          <GatewayAddress
            label="Target address"
            id="forward-target"
            hint="The container or machine that answers"
            error={refused("target")}
            value={target}
            placeholder="10.0.4.5"
            onChange={setTarget}
          />
          <Field
            label="Target port"
            htmlFor="forward-target-port"
            hint="Empty keeps the port it arrived on"
            error={refused("targetPort")}
          >
            <Input
              id="forward-target-port"
              value={targetPort}
              inputMode="numeric"
              placeholder="same"
              onChange={(event) => setTargetPort(event.target.value)}
              className="font-id"
              autoComplete="off"
            />
          </Field>
        </FieldRow>

        <ChoiceField label="The visitor’s address">
          <ChoiceGrid
            columns="fill"
            className="sm:grid-cols-[repeat(auto-fit,minmax(min(10rem,100%),1fr))]"
          >
            {SOURCE_NAT.map((option) => (
              <ChoiceCard
                key={option.value}
                selected={sourceNat === option.value}
                onClick={() => setSourceNat(option.value)}
              >
                <ChoiceCardTitle>{option.title}</ChoiceCardTitle>
                <ChoiceCardHint>{option.hint}</ChoiceCardHint>
              </ChoiceCard>
            ))}
          </ChoiceGrid>
        </ChoiceField>

        <GatewayAddress
          label="Allowed sources"
          id="forward-sources"
          hint="Optional, comma-separated networks. Empty lets anyone in."
          error={refused("sources")}
          value={sources}
          placeholder="203.0.113.0/24, 198.51.100.7"
          onChange={setSources}
        />

        <Notice title="A forward admits its own traffic">
          Its connections are marked and accepted in the firewall&rsquo;s forward and input chains,
          and in Docker&rsquo;s, so there is no rule to add there. The allowed sources above are the
          only filter it has.
        </Notice>

        {ready && (
          <GatewayEffect
            current={saved && translationEffect(saved)}
            draft={translationEffect(body)}
          />
        )}
        <ImpactList {...review} />

        {forward && (
          <ForwardReadiness
            forward={forward}
            deciding={saving === "decide"}
            onDecide={canSave && unchanged && !busy ? () => void submit("decide") : undefined}
          />
        )}

        {family ? (
          <ForwardingOff
            family={family}
            message={message}
            disabled={busy}
            onTurnedOn={review.retry}
          />
        ) : (
          message &&
          !refusedField(error) && (
            <p role="alert" className="animate-rise text-body text-destructive">
              {message}
            </p>
          )
        )}
      </GatewayEditor>
      {dialog}
    </>
  )
}

/** Whether a refusal named a field that one of the form's own fields shows. */
function refusedField(error: unknown) {
  return (
    error instanceof ApiError &&
    ["name", "interface", "ports", "target", "targetPort", "sources"].includes(error.field ?? "")
  )
}
