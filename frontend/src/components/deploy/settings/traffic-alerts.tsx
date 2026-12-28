"use client"

import { useId, useState } from "react"
import Link from "next/link"
import {
  CrossCircle,
  NetworkDevice,
  PaperAirplane,
  Pause,
  Pencil,
  Play,
  Plus,
  Stopwatch,
  Trash,
  type Icon,
} from "@/components/icons"
import { del, post, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import { plural, relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { NotificationChannel, TrafficAlert, TrafficAlertKind } from "@/lib/types"
import { ALERT_KINDS, latency } from "@/lib/requests"
import { useArrivals } from "@/hooks/use-arrivals"
import { useAuth } from "@/hooks/use-auth"
import { useColumnWidth } from "@/hooks/use-column-width"
import { ChoiceCard, ChoiceCardHint, ChoiceCardTitle, ChoiceGrid } from "@/components/choice-card"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Field, FieldRow, FormNote, OptionList, OptionRow } from "@/components/form"
import { Meter } from "@/components/meter"
import { ProductLogo } from "@/components/product-logo"
import { ChannelGlyph } from "@/components/deploy/vocabulary"
import { SidePanel, SidePanelFooter } from "@/components/side-panel"
import { EmptyNote, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import type { Tone } from "@/components/tone"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { useConfirm } from "@/components/confirm-dialog"
import { VerbActions, type Verb } from "@/components/verbs"
import { SettingSection } from "@/components/settings/setting-card"
import type { Automation } from "@/components/deploy/settings/automation/use-automation"

/**
 * Traffic alerts: the request record, watched.
 *
 * A rule is a sentence — "more than 1% of requests fail over 5 min" — and the
 * list reads each one as its sentence, never cut short, with the state it is
 * in, how close the last reading came to its line on a meter with the line
 * drawn across it, and a count that opens its recipients. The rule editor
 * is the same sheet Logs opens to add the first rule. "Send test"
 * delivers a rule as if it had just fired, so the message is seen on the
 * operator's own phone before it is trusted to wake them.
 */

const KIND_GLYPH: Record<TrafficAlertKind, Icon> = {
  error_rate: CrossCircle,
  latency: Stopwatch,
  silence: NetworkDevice,
}

/** The limit a kind starts from when it is picked. */
const DEFAULTS: Record<TrafficAlertKind, { threshold: number; windowMinutes: number }> = {
  error_rate: { threshold: 1, windowMinutes: 5 },
  latency: { threshold: 1000, windowMinutes: 5 },
  silence: { threshold: 0, windowMinutes: 10 },
}

const CHANNEL_KIND: Record<NotificationChannel["kind"], string> = {
  discord: "Discord",
  slack: "Slack",
  telegram: "Telegram",
  email: "E-mail",
  webhook: "Webhook",
  ntfy: "ntfy",
  gotify: "Gotify",
  pushover: "Pushover",
  mattermost: "Mattermost",
  teams: "Microsoft Teams",
}

/** The channels a rule tells: the ones it names, or every enabled one. */
export function toldBy(ids: number[], channels: NotificationChannel[]) {
  return ids.length === 0
    ? channels.filter((channel) => channel.enabled)
    : channels.filter((channel) => ids.includes(channel.id))
}

/**
 * Who a rule tells, as the services they post to and their names: "tells"
 * the channels it names, "tells every channel:" when it names none and so
 * reaches every enabled one — and, in amber, that nobody is told when there
 * is no channel for it to reach.
 */
export function ChannelNames({
  ids,
  channels,
  className,
}: {
  ids: number[]
  channels: NotificationChannel[]
  className?: string
}) {
  const told = toldBy(ids, channels)
  if (told.length === 0)
    return (
      <span className={cn("text-warning", className)}>
        {ids.length === 0
          ? "no channels yet — nobody is told"
          : "tells channels since removed — nobody is told"}
      </span>
    )
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1", className)}>
      <span>{ids.length === 0 ? "tells every channel:" : "tells"}</span>
      {told.map((channel) => (
        <span key={channel.id} className="inline-flex min-w-0 items-center gap-1">
          <ChannelGlyph channel={channel} />
          <span className="truncate text-foreground">{channel.name}</span>
        </span>
      ))}
    </span>
  )
}

/** Where a rule stands against its line, as the tone a figure takes. */
function standing(rule: TrafficAlert): Tone {
  if (!rule.enabled || !rule.checkedAt) return "default"
  if (rule.state === "firing") return "danger"
  return rule.kind !== "silence" && rule.observed >= rule.threshold * 0.8 ? "warning" : "default"
}

/** The rule's limit in its own unit: "1%", "1 s". */
function limitWords(rule: Pick<TrafficAlert, "kind" | "threshold">) {
  return rule.kind === "latency" ? latency(rule.threshold) : `${rule.threshold}%`
}

export function TrafficAlerts({
  projectId,
  automation,
}: {
  projectId: number
  automation: Pick<Automation, "alerts" | "channels">
}) {
  const { can } = useAuth()
  const canAdmin = can("system.admin")
  const { confirm, dialog } = useConfirm()
  const { alerts, channels } = automation
  const [editing, setEditing] = useState<{ rule?: TrafficAlert; kind?: TrafficAlertKind }>()

  const channelList = channels.data ?? []
  // Firing first: the rule that is paging somebody is the one a reader came for.
  const rules = [...(alerts.data?.alerts ?? [])].sort(
    (a, b) => Number(b.enabled && b.state === "firing") - Number(a.enabled && a.state === "firing"),
  )
  // Paused channels remain editable, but delivery skips them even when named.
  const enabled = channels.data?.filter((channel) => channel.enabled)
  const allChannels = rules.some((rule) => rule.channels.length === 0)

  const test = async (rule: TrafficAlert) => {
    try {
      const out = await post<{ delivered: number; failed: number; channels: number }>(
        `/deploy/${projectId}/alerts/${rule.id}/test`,
        {},
      )
      if (out.channels === 0) {
        notify.error("No channel to send to", undefined, {
          description: "Add a notification channel first, or name one on the rule.",
        })
      } else if (out.failed > 0) {
        notify.error(`Delivered to ${out.delivered}, failed for ${out.failed}`, undefined, {
          description: "Open Notification channels to see each delivery.",
        })
      } else {
        notify.success(`Test sent to ${plural(out.delivered, "channel")}`)
      }
    } catch (error) {
      notify.error("Could not send the test", error)
    }
  }

  const remove = (rule: TrafficAlert) => {
    const words = ALERT_KINDS[rule.kind]
    confirm({
      title: `Remove ${words.label} alert`,
      confirmLabel: "Remove alert",
      subject: {
        mark: <KindTile kind={rule.kind} />,
        name: words.label,
        facts: <span>{words.describe(rule.threshold, rule.windowMinutes)}</span>,
      },
      description:
        "Nobody is told when it crosses its line again. The request record and the other rules are not touched.",
      action: async () => {
        await del(`/deploy/${projectId}/alerts/${rule.id}`)
      },
      onDone: () => alerts.refresh(),
    })
  }

  const toggle = async (rule: TrafficAlert, enabled: boolean) => {
    try {
      await put(`/deploy/${projectId}/alerts/${rule.id}`, {
        kind: rule.kind,
        threshold: rule.threshold,
        windowMinutes: rule.windowMinutes,
        channels: rule.channels,
        enabled,
      })
      alerts.refresh()
    } catch (error) {
      notify.error("Could not change the alert", error)
    }
  }

  const verbsFor = (rule: TrafficAlert): Verb[] => [
    {
      key: "test",
      label: "Send test",
      icon: PaperAirplane,
      run: () => void test(rule),
    },
    {
      key: "edit",
      label: "Edit",
      icon: Pencil,
      run: () => setEditing({ rule }),
    },
    {
      key: rule.enabled ? "pause" : "resume",
      label: rule.enabled ? "Pause" : "Resume",
      icon: rule.enabled ? Pause : Play,
      run: () => void toggle(rule, !rule.enabled),
    },
    {
      key: "remove",
      label: "Remove",
      icon: Trash,
      danger: true,
      run: () => remove(rule),
    },
  ]

  return (
    <SettingSection
      id="alerts"
      title="Traffic alerts"
      state={
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          {rules.length > 0 && (
            <>
              <span className="numeric">{plural(rules.length, "rule")}</span>
              <span aria-hidden>·</span>
            </>
          )}
          <Button variant="link" size="xs" asChild className="h-auto px-0 text-xs">
            <Link href="/deploy/notifications">
              {allChannels && enabled?.length
                ? plural(enabled.length, "notification channel")
                : "Notification channels"}
            </Link>
          </Button>
          {allChannels && enabled?.length === 0 && (
            <span className="text-warning">Nobody is told</span>
          )}
        </span>
      }
      actions={
        canAdmin && (
          <Button size="sm" variant="outline" onClick={() => setEditing({})}>
            <Plus className="size-3.5" /> Add alert
          </Button>
        )
      }
    >
      {alerts.loading && !alerts.data ? (
        <ChoiceListSkeleton rows={2} />
      ) : alerts.error && !alerts.data ? (
        <ErrorState error={alerts.error} onRetry={alerts.refresh} />
      ) : rules.length === 0 ? (
        // The consequence, once. How an alert works is the sheet's to say,
        // and the three cards below are what one can watch for.
        <div className="space-y-3">
          <EmptyNote className="max-w-prose px-0 py-0 text-left">
            Nobody is told when this deployment fails, slows down or goes quiet.
          </EmptyNote>
          {canAdmin && (
            <ChoiceGrid columns={3} className="lg:grid-cols-3">
              {(Object.keys(ALERT_KINDS) as TrafficAlertKind[]).map((kind) => (
                <StarterCard key={kind} kind={kind} onClick={() => setEditing({ kind })} />
              ))}
            </ChoiceGrid>
          )}
        </div>
      ) : (
        <AlertRules
          rules={rules}
          channels={enabled}
          verbsFor={canAdmin ? verbsFor : undefined}
          onEdit={canAdmin ? (rule) => setEditing({ rule }) : undefined}
        />
      )}

      <SidePanel
        open={editing !== undefined}
        onOpenChange={(open) => !open && setEditing(undefined)}
        title={editing?.rule ? "Edit alert" : "Add alert"}
        description="A rule over this deployment's request record, told to your notification channels once when it crosses its line and once when it comes back."
        size="md"
      >
        {editing && (
          <AlertForm
            projectId={projectId}
            rule={editing.rule}
            kind={editing.kind}
            channels={channelList}
            onDone={() => {
              setEditing(undefined)
              alerts.refresh()
            }}
            onCancel={() => setEditing(undefined)}
          />
        )}
      </SidePanel>
      {dialog}
    </SettingSection>
  )
}

/**
 * The rules, as cards. The list rises once as it first appears; after that
 * only a rule that was not in it a moment ago does — one just added from the
 * sheet — and a poll that merely re-sorts them moves nothing.
 */
function AlertRules({
  rules,
  channels,
  verbsFor,
  onEdit,
}: {
  rules: TrafficAlert[]
  channels?: NotificationChannel[]
  verbsFor?: (rule: TrafficAlert) => Verb[]
  onEdit?: (rule: TrafficAlert) => void
}) {
  const arrived = useArrivals(rules.map((rule) => String(rule.id)))
  const [column, width] = useColumnWidth("rem")
  return (
    <div ref={column}>
      <ChoiceList aria-label="Alert rules" className="animate-rise">
        {rules.map((rule) => (
          <AlertRow
            key={rule.id}
            rule={rule}
            wide={width >= 40}
            channels={rule.channels.length ? channels : undefined}
            verbs={verbsFor?.(rule)}
            onEdit={onEdit && (() => onEdit(rule))}
            className={cn(arrived.has(String(rule.id)) && "animate-rise")}
          />
        ))}
      </ChoiceList>
    </div>
  )
}

/** A rule with its own selection needs the exact recipients even for a read-only user. */
function RuleRecipients({ channels }: { channels: NotificationChannel[] }) {
  if (!channels.length) return <span className="text-hint text-warning">Nobody is told</span>
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="link" size="xs" className="h-auto px-0">
          {plural(channels.length, "channel")}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Alert recipients">
        <ul className="space-y-2 text-body">
          {channels.map((channel) => (
            <li key={channel.id} className="flex items-center gap-2">
              <ChannelGlyph channel={channel} />
              <span className="min-w-0 wrap-anywhere">{channel.name}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

function KindTile({ kind, className }: { kind: TrafficAlertKind; className?: string }) {
  return <ProductLogo size="sm" fallback={KIND_GLYPH[kind]} className={className} />
}

/** A rule to start from, for a deployment with none: it opens the form set to it. */
function StarterCard({ kind, onClick }: { kind: TrafficAlertKind; onClick: () => void }) {
  const Glyph = KIND_GLYPH[kind]
  const words = ALERT_KINDS[kind]
  const start = DEFAULTS[kind]
  return (
    <ChoiceCard onClick={onClick} className="min-h-0 gap-1 p-2.5">
      <span className="flex min-w-0 items-center gap-2">
        <Glyph aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <ChoiceCardTitle className="truncate">{words.label}</ChoiceCardTitle>
      </span>
      <ChoiceCardHint>
        {kind === "silence"
          ? `nothing for ${start.windowMinutes} min`
          : words.describe(start.threshold, start.windowMinutes)}
      </ChoiceCardHint>
    </ChoiceCard>
  )
}

/**
 * One rule, as the card a configured thing in a list is (D5): its kind's tile,
 * its kind's name over its sentence, and the state it is in. The sentence is
 * whole on a phone — it wraps there rather than truncating, because there the
 * sentence *is* the rule.
 *
 * The state is said once. While the rule runs it says the last reading
 * ("Firing · 4.2% failing"); beside it on a wider screen a meter draws that
 * reading against the rule's line, with the line across it. A paused rule says
 * "Paused" and is not faded: the three inks carry it, not an opacity.
 */
function AlertRow({
  rule,
  wide,
  channels,
  verbs,
  onEdit,
  className,
}: {
  rule: TrafficAlert
  wide: boolean
  /** Available recipients for a rule that names its own. */
  channels?: NotificationChannel[]
  verbs?: Verb[]
  /** Opens the rule's sheet; absent for a reader who may not change it. */
  onEdit?: () => void
  className?: string
}) {
  const words = ALERT_KINDS[rule.kind]
  const tone = standing(rule)
  const sentence = words.describe(rule.threshold, rule.windowMinutes)
  const firing = rule.enabled && rule.state === "firing"
  const status = !rule.enabled ? (
    <Status key="paused" tone="stopped" label="Paused" className="animate-rise" />
  ) : firing ? (
    <Status
      key="firing"
      tone="danger"
      label={`Firing · ${words.read(rule.observed)}${wide && rule.stateSince ? ` since ${relativeTime(rule.stateSince)}` : ""}`}
      className="animate-rise"
    />
  ) : (
    <Status
      key={rule.checkedAt ? "quiet" : "waiting"}
      tone="running"
      label={rule.checkedAt ? `Quiet · ${words.read(rule.observed)}` : "Waiting for a reading"}
      className="animate-rise"
    />
  )
  const scale = Math.max(rule.threshold * 2, rule.observed * 1.1, 1)
  return (
    <ChoiceRow
      verb={`Edit ${words.label}, ${sentence}`}
      onSelect={onEdit}
      disabled={!onEdit}
      className={className}
      leading={<KindTile kind={rule.kind} />}
      title={words.label}
      description={<span className="whitespace-normal">{sentence}</span>}
      trailing={
        wide && (
          <span className="flex items-center gap-3">
            {rule.kind !== "silence" && rule.checkedAt && (
              <Meter
                value={(rule.observed / scale) * 100}
                mark={(rule.threshold / scale) * 100}
                tone={tone}
                label={`${words.read(rule.observed)} against a ${limitWords(rule)} line`}
                className="w-24 shrink-0"
              />
            )}
            {status}
          </span>
        )
      }
      actions={
        verbs && (
          <VerbActions
            dim
            verbs={verbs}
            // Two rules of one kind are told apart by their sentence.
            menuLabel={`Actions for ${words.label}, ${sentence}`}
          />
        )
      }
    >
      {(!wide || channels) && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          {!wide && status}
          {channels && <RuleRecipients channels={toldBy(rule.channels, channels)} />}
        </div>
      )}
    </ChoiceRow>
  )
}

/**
 * One rule as a form: what to watch, the line, the window, who to tell.
 *
 * The kind is picked by its glyph from three cards and decides the unit,
 * which sits inside the limit's own edge, so a limit typed for "slow
 * responses" is never read as a percentage. The rule is spoken back at the
 * foot, where the command that saves it is, before it is saved. The form
 * brings its own footer because it opens in two sheets — here, and over the
 * Logs page's readings — and a rule is written the same way in both (§4).
 */
export function AlertForm({
  projectId,
  rule,
  kind: preset,
  channels,
  onDone,
  onCancel,
}: {
  projectId: number
  rule?: TrafficAlert
  /** The kind a new rule starts as, when the reader chose one to start from. */
  kind?: TrafficAlertKind
  channels: NotificationChannel[]
  onDone: () => void
  onCancel: () => void
}) {
  const start = rule?.kind ?? preset ?? "error_rate"
  const [kind, setKind] = useState<TrafficAlertKind>(start)
  const [threshold, setThreshold] = useState(String(rule?.threshold ?? DEFAULTS[start].threshold))
  const [windowMinutes, setWindowMinutes] = useState(
    String(rule?.windowMinutes ?? DEFAULTS[start].windowMinutes),
  )
  const [selected, setSelected] = useState<number[]>(rule?.channels ?? [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const words = ALERT_KINDS[kind]
  const limit = Number(threshold) || 0
  const recipients = toldBy(selected, channels).filter((channel) => channel.enabled).length
  const formId = useId()

  const choose = (next: TrafficAlertKind) => {
    setKind(next)
    if (next === "latency" && Number(threshold) <= 100) setThreshold("1000")
    if (next === "error_rate" && Number(threshold) > 100) setThreshold("1")
    if (next === "silence" && Number(windowMinutes) < 5) setWindowMinutes("10")
  }

  const save = async () => {
    setSaving(true)
    setError(undefined)
    const body = {
      kind,
      threshold: kind === "silence" ? 0 : Number(threshold),
      windowMinutes: Number(windowMinutes),
      channels: selected,
      enabled: rule?.enabled ?? true,
    }
    try {
      if (rule) await put(`/deploy/${projectId}/alerts/${rule.id}`, body)
      else await post(`/deploy/${projectId}/alerts`, body)
      notify.success(rule ? "Alert updated" : "Alert added", {
        description: `${words.label}: ${words.describe(body.threshold, body.windowMinutes)}.`,
      })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      id={formId}
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <Field label="Watch for">
        <ChoiceGrid
          mode="single"
          label="Alert kind"
          columns={3}
          className="grid-cols-1 sm:grid-cols-3 lg:grid-cols-3 @max-md/overlay:grid-cols-1!"
        >
          {(Object.keys(ALERT_KINDS) as TrafficAlertKind[]).map((option) => {
            const Glyph = KIND_GLYPH[option]
            return (
              <ChoiceCard
                key={option}
                selected={kind === option}
                onClick={() => choose(option)}
                className="min-h-0 gap-1 p-2.5"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Glyph
                    aria-hidden
                    className={cn(
                      "size-4 shrink-0",
                      kind === option ? "text-brand" : "text-muted-foreground",
                    )}
                  />
                  <ChoiceCardTitle className="min-w-0 wrap-anywhere">
                    {ALERT_KINDS[option].label}
                  </ChoiceCardTitle>
                </span>
                <ChoiceCardHint className="line-clamp-2">{ALERT_KINDS[option].hint}</ChoiceCardHint>
              </ChoiceCard>
            )
          })}
        </ChoiceGrid>
      </Field>

      {/* A hint here is what is read while typing: the limit spoken back in
          its unit, and a silence window's floor. What the figure measures is
          the chosen card's own line above, and the window's meaning is behind
          its ⓘ. */}
      <FieldRow>
        {kind !== "silence" && (
          <Field
            label={kind === "latency" ? "1 in 20 slower than" : "Failing share above"}
            htmlFor="alert-limit"
            hint={kind === "latency" && `= ${latency(limit)}`}
            error={error}
            // Back from No traffic, which has no line, the limit rises in.
            className="animate-rise"
          >
            <InputGroup>
              <InputGroupInput
                id="alert-limit"
                inputMode="decimal"
                value={threshold}
                onChange={(event) => setThreshold(event.target.value)}
                aria-label="Alert limit"
                className="numeric"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>{kind === "latency" ? "ms" : "%"}</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </Field>
        )}
        <Field
          label="Over"
          htmlFor="alert-window"
          hint={kind === "silence" && "At least 5 minutes."}
          info={
            kind === "silence"
              ? "Minutes with no requests at all."
              : "The window each reading is taken over."
          }
          error={kind === "silence" ? error : undefined}
        >
          <InputGroup>
            <InputGroupInput
              id="alert-window"
              inputMode="numeric"
              value={windowMinutes}
              onChange={(event) => setWindowMinutes(event.target.value)}
              aria-label="Alert window in minutes"
              className="numeric"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupText>min</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
        </Field>
      </FieldRow>

      <Field label="Tell">
        {channels.length === 0 ? (
          <FormNote>
            No notification channels yet — the rule reaches every channel you add later.{" "}
            <Link
              href="/deploy/notifications"
              className="text-foreground underline-offset-2 hover:underline"
            >
              Add a channel
            </Link>
          </FormNote>
        ) : (
          <div className="space-y-1.5">
            <OptionList>
              {channels.map((channel) => (
                <OptionRow
                  key={channel.id}
                  title={
                    <span className="inline-flex items-center gap-2">
                      <ChannelGlyph channel={channel} />
                      {channel.name}
                    </span>
                  }
                  hint={`${CHANNEL_KIND[channel.kind]} · ${channel.target || channel.url}${channel.enabled ? "" : " · paused"}`}
                  checked={selected.includes(channel.id)}
                  onCheckedChange={(on) =>
                    setSelected((prev) =>
                      on ? [...prev, channel.id] : prev.filter((id) => id !== channel.id),
                    )
                  }
                />
              ))}
            </OptionList>
            {/* Said only when it changes who is told; "2 chosen" counted the
                switches right above it. It rises in as the last one goes off. */}
            {selected.length === 0 && (
              <FormNote className="animate-rise">
                None chosen: every enabled channel is told.
              </FormNote>
            )}
          </div>
        )}
      </Field>

      {/* The sheet's footer, brought by the form: it opens inside two sheets
          and its command has to stay beside the rule it saves. */}
      <SidePanelFooter>
        <p className="mr-auto min-w-0 basis-full text-hint text-muted-foreground sm:basis-auto">
          {words.label}:{" "}
          {words.describe(kind === "silence" ? 0 : limit, Number(windowMinutes) || 0)}.{" "}
          <span className={cn("numeric", !recipients && "text-warning")}>
            {recipients ? plural(recipients, "enabled channel") : "No enabled channels"}
          </span>
        </p>
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" form={formId} pending={saving}>
          {rule ? "Save alert" : "Add alert"}
        </Button>
      </SidePanelFooter>
    </form>
  )
}
