"use client"

import { useState } from "react"
import { del, post, put } from "@/lib/api"
import { asListed } from "@/lib/current-row"
import type { CurrentRow } from "@/lib/current-row"
import { calendarDate, compactCount } from "@/lib/format"
import { notify } from "@/lib/toast"
import type { LimitProfile, ProtectionLimit, ProtectionPressure } from "@/lib/types"
import { Pencil, ShieldCheck, Trash } from "@/components/icons"
import { useConfirm, type ConfirmRequest } from "@/components/confirm-dialog"
import {
  ChoiceCard,
  ChoiceField,
  ChoiceCardHint,
  ChoiceCardTitle,
  ChoiceGrid,
} from "@/components/choice-card"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Field, FieldRow, OptionRow } from "@/components/form"
import { useDiscardGuard, useMoved } from "@/components/discard-guard"
import { DimActions } from "@/components/icon-action"
import { Modal } from "@/components/modal"
import { ProductLogo } from "@/components/product-logo"
import { VerbMenu, type Verb } from "@/components/verbs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Status } from "@/components/status-dot"
import { Segments } from "@/components/segments"
import { useAuth } from "@/hooks/use-auth"
import { totalWord } from "@/components/network/gateway/reading"
import {
  limitFromProfile,
  limitProduct,
  limitRequest,
  limitSentence,
  metersWord,
  portsWord,
  type LimitRequest,
} from "@/components/network/protection/reading"

/** The confirmation that removes a limit, asked from its row's menu and from its editor. */
function removal(limit: ProtectionLimit, done: () => void): ConfirmRequest {
  return {
    title: `Remove ${limit.name}`,
    confirmLabel: "Remove",
    description: <p>{portsWord(limit)} is no longer limited and the limit is forgotten.</p>,
    action: async () => {
      await del(`/network/protection/limits/${limit.id}`)
      notify.success("Limit removed")
      done()
      return "reported"
    },
  }
}

/**
 * Every rate limit as a lit card that opens its editor: the port it guards,
 * how many new connections it allows and to whom, what it does to the rest,
 * and how many packets it has refused since the table was loaded. Edit and
 * Remove are the row's menu.
 */
export function LimitList({
  limits,
  pressure,
  current,
  onOpen,
  onChanged,
}: {
  limits: ProtectionLimit[]
  /** The recorded refusals and open counts, for an administrator. */
  pressure?: ProtectionPressure
  /** The limit as the server has it now: a switch saves the whole of it. */
  current: CurrentRow<ProtectionLimit>
  onOpen: (limit: ProtectionLimit) => void
  onChanged: () => void
}) {
  const { confirm, dialog } = useConfirm({ refresh: onChanged }, limits)
  const { can } = useAuth()
  const admin = can("system.admin")
  const [busy, setBusy] = useState<number>()
  const verbs = (limit: ProtectionLimit): Verb[] => [
    { key: "edit", label: "Edit", icon: Pencil, run: () => onOpen(limit) },
    ...(can("destructive")
      ? [
          {
            key: "remove",
            label: "Remove",
            icon: Trash,
            danger: true,
            run: () => confirm((limits) => removal(asListed(limits, limit), onChanged)),
          },
        ]
      : []),
  ]
  const toggle = (limit: ProtectionLimit, enabled: boolean) => {
    if (!enabled) {
      confirm((limits) => ({
        title: `Switch off ${limit.name}`,
        confirmLabel: "Switch off",
        description: (
          <p>
            {portsWord(asListed(limits, limit))} is no longer limited until it is switched on again:{" "}
            {limitSentence(asListed(limits, limit))}. The limit is kept.
          </p>
        ),
        action: async () => {
          await put(
            `/network/protection/limits/${limit.id}`,
            limitRequest(await current(limit), false),
          )
          notify.success(`${limit.name} is off`)
          onChanged()
        },
      }))
      return
    }
    setBusy(limit.id)
    current(limit)
      .then((now) => put(`/network/protection/limits/${limit.id}`, limitRequest(now, true)))
      .then(() => {
        notify.success(`${limit.name} is on`)
        onChanged()
      })
      .catch((err) => notify.error(`${limit.name} was not changed`, err))
      .finally(() => setBusy(undefined))
  }
  return (
    <>
      <ChoiceList>
        {limits.map((limit, index) => (
          <ChoiceRow
            key={limit.id}
            index={index}
            leading={<ProductLogo id={limitProduct(limit)} size="sm" fallback={ShieldCheck} />}
            title={
              <span className={limit.enabled ? undefined : "text-muted-foreground"}>
                {limit.name}
              </span>
            }
            verb={admin ? `Edit ${limit.name}` : `Open ${limit.name}`}
            description={
              <>
                {/* When the figure loses its column it leads the
                    line, which is cut at its end. */}
                <span className="numeric @2xl/choice:hidden">
                  {!admin && (limit.enabled ? "in force · " : "off · ")}
                  {compactCount(limit.packets)} refused{" · "}
                </span>
                {[limitSentence(limit), metersWord(limit)].filter(Boolean).join(" · ")}
              </>
            }
            trailing={
              <span className="flex items-center gap-4">
                <RefusalPeak points={pressure?.limits.find((l) => l.id === limit.id)?.refused} />
                <span
                  className="numeric hidden w-24 text-right @2xl/choice:grid"
                  title={totalWord(limit.total, calendarDate)}
                >
                  <span className="text-body font-medium">{compactCount(limit.packets)}</span>
                  <span className="text-micro text-muted-foreground">refused</span>
                </span>
                {admin ? (
                  <Switch
                    checked={limit.enabled}
                    // Switching off gives protection away, which the server
                    // asks the destructive capability for.
                    disabled={busy === limit.id || (limit.enabled && !can("destructive"))}
                    onCheckedChange={(next) => toggle(limit, next)}
                    aria-label={`${limit.name} in force`}
                  />
                ) : (
                  <Status
                    className="@max-2xl/choice:hidden"
                    tone={limit.enabled ? "running" : "stopped"}
                    label={limit.enabled ? "In force" : "Off"}
                  />
                )}
              </span>
            }
            actions={
              admin && (
                <DimActions>
                  <VerbMenu verbs={verbs(limit)} label={`${limit.name} actions`} />
                </DimActions>
              )
            }
            onSelect={() => onOpen(limit)}
          />
        ))}
      </ChoiceList>
      {dialog}
    </>
  )
}

/** The highest recorded minute in the last day, beside the cumulative count. */
function RefusalPeak({ points }: { points?: { value: number }[] }) {
  if (!points || points.length < 2) return null
  const peak = points.reduce((high, point) => Math.max(high, point.value), 0)
  return (
    <span
      className="numeric hidden min-w-16 text-right whitespace-nowrap @2xl/choice:grid"
      title="Most refusals in one minute over the last 24 hours"
    >
      <span className="text-body font-medium">{compactCount(peak)}/min</span>
      <span className="text-micro text-muted-foreground">24h peak</span>
    </span>
  )
}

const PROTOCOLS = [
  { value: "tcp", label: "TCP" },
  { value: "udp", label: "UDP" },
  { value: "both", label: "TCP and UDP" },
] as const

const PERS = [
  { value: "second", label: "a second" },
  { value: "minute", label: "a minute" },
  { value: "hour", label: "an hour" },
] as const

const ACTIONS = [
  { value: "drop", label: "Drop" },
  { value: "reject", label: "Reject" },
] as const

/** A figure typed into a number field, empty as zero: "no limit". */
const whole = (text: string) => (text.trim() === "" ? 0 : Number(text))

/**
 * The editor for one rate limit. Two things can be limited and either may be
 * left out: how fast new connections arrive (a rate, per second, minute or
 * hour, with a burst) and how many may be open at once; one of the two is
 * needed. "Count each address on its own" makes both per visitor, which is
 * what stops one scanner using everybody's allowance. Drop is silent; reject
 * tells the sender, which is kinder to a legitimate client and louder to a
 * scanner.
 */
export function LimitModal({
  limit,
  profiles = [],
  capacity,
  onOpenChange,
  onSaved,
}: {
  limit?: ProtectionLimit
  /** Starting points for a new limit on a common service. */
  profiles?: LimitProfile[]
  /** The open counts against this limit's ceilings, for an administrator. */
  capacity?: ProtectionPressure["limits"][number]
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const { can } = useAuth()
  // A reader opens a limit to read it; nothing in the form answers them.
  const writable = can("system.admin")
  const { confirm, dialog } = useConfirm()
  const [profile, setProfile] = useState(limit?.profile ?? "")
  const [name, setName] = useState(limit?.name ?? "")
  const [protocol, setProtocol] = useState<ProtectionLimit["protocol"]>(limit?.protocol ?? "tcp")
  const [ports, setPorts] = useState(limit?.ports ?? "")
  const [rate, setRate] = useState(limit?.rate ? String(limit.rate) : "")
  const [per, setPer] = useState<ProtectionLimit["per"]>(limit?.per || "minute")
  const [burst, setBurst] = useState(limit?.burst ? String(limit.burst) : "")
  const [perSource, setPerSource] = useState(limit?.perSource ?? true)
  const [max, setMax] = useState(limit?.maxConnections ? String(limit.maxConnections) : "")
  const [global, setGlobal] = useState(
    limit?.globalConnections ? String(limit.globalConnections) : "",
  )
  const [action, setAction] = useState<ProtectionLimit["action"]>(limit?.action ?? "drop")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { asking, dismiss, footer } = useDiscardGuard({
    dirty: useMoved(
      profile,
      name,
      protocol,
      ports,
      rate,
      per,
      burst,
      perSource,
      max,
      global,
      action,
    ),
    busy,
    onClose: () => onOpenChange(false),
  })

  const applyProfile = (p: LimitProfile) => {
    const f = limitFromProfile(p)
    setProfile(p.id)
    setName(f.name)
    setProtocol(f.protocol)
    setPorts(f.ports)
    setRate(f.rate)
    setPer(f.per)
    setBurst(f.burst)
    setPerSource(f.perSource)
    setMax(f.max)
    setGlobal(f.global)
    setAction(f.action)
  }
  const figures = [rate, burst, max, global].every((t) => t.trim() === "" || /^\d+$/.test(t.trim()))
  const limited = whole(rate) > 0 || whole(max) > 0 || whole(global) > 0
  const ready = name.trim() && ports.trim() && figures && limited
  const body: LimitRequest = {
    name: name.trim(),
    protocol,
    ports: ports.trim(),
    rate: whole(rate),
    per,
    burst: whole(rate) > 0 ? whole(burst) : 0,
    perSource,
    maxConnections: whole(max),
    globalConnections: whole(global),
    profile,
    action,
  }
  const submit = async () => {
    setBusy(true)
    setError(undefined)
    try {
      if (limit) await put(`/network/protection/limits/${limit.id}`, body)
      else await post("/network/protection/limits", body)
      notify.success(limit ? "Limit saved" : "Limit made", {
        description: "It is made again at every boot.",
      })
      onOpenChange(false)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const remove = () => {
    if (!limit) return
    confirm(
      removal(limit, () => {
        onOpenChange(false)
        onSaved()
      }),
    )
  }
  return (
    <>
      <Modal
        open
        onOpenChange={dismiss}
        title={limit ? limit.name : "New rate limit"}
        description="Slow down or cap the connections to a port"
        actions={
          limit &&
          writable &&
          can("destructive") && (
            <Button size="sm" variant="danger" onClick={remove} disabled={busy}>
              Remove
            </Button>
          )
        }
        footer={
          footer ??
          (writable ? (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" form="limit-form" disabled={!ready || busy} pending={busy}>
                {limit ? "Save limit" : "Make limit"}
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          ))
        }
      >
        <form
          id="limit-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (writable && ready && !busy && !asking) void submit()
          }}
        >
          {/* One fieldset, so a reader's copy of the form is switched off in
              one place. */}
          <fieldset disabled={!writable} className="min-w-0">
            <div className="flex min-w-0 flex-col gap-5">
              {!limit && profiles.length > 0 && (
                <ChoiceField label="Start from a service">
                  <ChoiceGrid
                    columns="fill"
                    className="grid-cols-[repeat(auto-fit,minmax(min(8rem,100%),1fr))]"
                  >
                    {profiles.map((p) => (
                      <ChoiceCard
                        key={p.id}
                        selected={profile === p.id}
                        onClick={() => applyProfile(p)}
                      >
                        <ChoiceCardTitle>{p.name}</ChoiceCardTitle>
                        <ChoiceCardHint className="font-id">
                          {p.ports}/{p.protocol === "both" ? "tcp+udp" : p.protocol}
                        </ChoiceCardHint>
                      </ChoiceCard>
                    ))}
                  </ChoiceGrid>
                  {profile && (
                    <p className="text-hint text-muted-foreground">
                      {profiles.find((p) => p.id === profile)?.why} Every figure below is yours to
                      change.
                    </p>
                  )}
                </ChoiceField>
              )}
              <Field label="Name" htmlFor="limit-name" hint="What it protects: SSH, the website">
                <Input
                  id="limit-name"
                  value={name}
                  placeholder="SSH"
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="off"
                />
              </Field>
              <FieldRow className="sm:grid-cols-[3fr_2fr]">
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
                <Field
                  label="Ports"
                  htmlFor="limit-ports"
                  hint="One port, or a range like 8000-8010"
                >
                  <Input
                    id="limit-ports"
                    value={ports}
                    inputMode="numeric"
                    placeholder="22"
                    onChange={(event) => setPorts(event.target.value)}
                    className="font-id"
                    autoComplete="off"
                  />
                </Field>
              </FieldRow>
              <FieldRow>
                <Field label="New connections" htmlFor="limit-rate" hint="Empty for no rate">
                  <Input
                    id="limit-rate"
                    value={rate}
                    inputMode="numeric"
                    placeholder="10"
                    onChange={(event) => setRate(event.target.value)}
                    autoComplete="off"
                  />
                </Field>
                <Field label="Burst" htmlFor="limit-burst" hint="Extra allowed at once">
                  <Input
                    id="limit-burst"
                    value={burst}
                    inputMode="numeric"
                    placeholder="5"
                    disabled={whole(rate) === 0}
                    onChange={(event) => setBurst(event.target.value)}
                    autoComplete="off"
                  />
                </Field>
              </FieldRow>
              <Field label="Per">
                <Segments
                  label="Per"
                  value={per}
                  options={[...PERS]}
                  onChange={setPer}
                  fill
                  scrollable
                />
              </Field>
              <FieldRow>
                <Field
                  label="Open at once, per address"
                  htmlFor="limit-max"
                  hint="The most one address may hold together. Empty for no ceiling."
                >
                  <Input
                    id="limit-max"
                    value={max}
                    inputMode="numeric"
                    placeholder="50"
                    onChange={(event) => setMax(event.target.value)}
                    autoComplete="off"
                  />
                </Field>
                <Field
                  label="Open at once, everyone"
                  htmlFor="limit-global"
                  hint="The most all addresses may hold together. Empty for none."
                >
                  <Input
                    id="limit-global"
                    value={global}
                    inputMode="numeric"
                    placeholder="2000"
                    onChange={(event) => setGlobal(event.target.value)}
                    autoComplete="off"
                  />
                </Field>
              </FieldRow>
              <OptionRow
                title="Count each address's rate on its own"
                hint="One scanner cannot use up everybody's allowance of new connections."
                checked={perSource}
                onCheckedChange={setPerSource}
              />
              <Field label="Over the limit">
                <Segments
                  label="Action"
                  value={action}
                  options={[...ACTIONS]}
                  onChange={setAction}
                  fill
                  scrollable
                />
              </Field>
              {!limited && (name || ports) && (
                <p className="text-hint text-muted-foreground">
                  A limit needs a rate, a number open at once, or both.
                </p>
              )}
              {ready && writable && (
                <p
                  aria-label="Limit summary"
                  className="text-hint wrap-anywhere text-muted-foreground"
                >
                  <strong className="text-foreground">{body.name}</strong> · {limitSentence(body)}
                </p>
              )}
              {capacity && <Capacity capacity={capacity} />}
              {error && (
                <p role="alert" className="animate-rise text-body text-destructive">
                  {error}
                </p>
              )}
            </div>
          </fieldset>
        </form>
      </Modal>
      {dialog}
    </>
  )
}

/** How close a limit's ceilings are to what is open now, and who holds most. */
function Capacity({ capacity }: { capacity: ProtectionPressure["limits"][number] }) {
  const busiest = capacity.topSources[0]
  return (
    <section aria-label="Open now" className="min-w-0 space-y-1.5 pt-2">
      <p className="text-body font-medium">Open now</p>
      <p className="text-hint text-muted-foreground">
        <span className="numeric text-foreground">{capacity.open.toLocaleString()}</span>{" "}
        connections to {capacity.ports}
        {capacity.globalConnections > 0
          ? ` of ${capacity.globalConnections.toLocaleString()} allowed for everyone`
          : ""}
        {busiest
          ? `; the busiest address, ${busiest.key}, holds ${busiest.count.toLocaleString()}${capacity.maxConnections > 0 ? ` of its ${capacity.maxConnections.toLocaleString()}` : ""}`
          : ""}
        .
      </p>
      {capacity.meters?.connSources != null && (
        <p className="text-hint text-muted-foreground">
          The per-address counter tracks {capacity.meters.connSources.toLocaleString()} sources of
          its {capacity.meters.capacity.toLocaleString()}.
        </p>
      )}
    </section>
  )
}
