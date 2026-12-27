"use client"

import { useState } from "react"
import { useMemoryState } from "@/lib/view-state"
import {
  Bell,
  ClockRewind,
  Copy,
  Envelope,
  Eye,
  EyeOff,
  PaperAirplane,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash,
} from "@/components/icons"
import { del, errorMessage, get, post, put } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { calendarDate, duration, plural, relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { notify } from "@/lib/toast"
import { useArrivals } from "@/hooks/use-arrivals"
import { useAuth } from "@/hooks/use-auth"
import { usePoll, type PollState } from "@/hooks/use-poll"
import type {
  NotificationChannel,
  NotificationChannelConfig,
  NotificationChannelKind,
  NotificationDelivery,
  NotificationEvent,
  NotificationOutcome,
} from "@/lib/types"
import { Page, PageContext } from "@/components/page"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Panel, PanelBody, PanelHeader, Well } from "@/components/panel"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { EmptyNote, ErrorState } from "@/components/state"
import { Stale } from "@/components/stale"
import { Status, StatusDot } from "@/components/status-dot"
import { SidePanel } from "@/components/side-panel"
import { Tag } from "@/components/tag"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceGrid, ProductCard } from "@/components/choice-card"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow, GroupRule } from "@/components/choice-row"
import {
  Field,
  FieldCheck,
  FieldChecks,
  FieldRow,
  FormFact,
  FormFacts,
  FormNote,
  FormSection,
  OptionList,
  OptionRow,
} from "@/components/form"
import { OutcomeStrip, type OutcomeTone } from "@/components/outcome-strip"
import {
  ProductGlyph,
  ProductLogo,
  channelProduct,
  webhookProduct,
} from "@/components/product-logo"
import { InitialsMark } from "@/components/user-avatar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupToggle,
} from "@/components/ui/input-group"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Textarea } from "@/components/ui/textarea"
import { Segments } from "@/components/segments"
import { VerbActions, VerbBar, type Verb } from "@/components/verbs"
import { latestAttempts, retryAttempt } from "@/components/alerts/delivery"
import { ChannelGlyph, channelMark, mailProduct } from "@/components/deploy/vocabulary"
import { useBreakpoint } from "@/lib/breakpoints"

/**
 * Where a deployment outcome is announced.
 *
 * Channels are global rather than per-project — one Discord room hears about
 * every release — which is why this is its own destination off the fleet
 * page rather than a tab nested under a single project.
 *
 * The identity line counts channels whose latest message failed or is being
 * retried, separately from the day's messages. Each channel's card says
 * how its last message went and shows its last fourteen as a strip, beside
 * the messages themselves, newest first. A card opens the channel's own
 * sheet: what it is, and every attempt to reach it.
 *
 * It carries no tiles (design-system §15 pass 2's exit). It had four, and each
 * said what something under it says with more in it: the channel count and
 * how many are paused are the Channels header's, the services are the cards'
 * marks, what was delivered and given up on over the last day are
 * the counts over the recent messages — where each message is also named,
 * with the run it announced — and the last message is that list's first row.
 */

// The order the picker and the empty page offer them in: the chat
// rooms most teams already have, mail, then the push services a phone
// subscribes to, and last the contract for a receiver of one's own.
const KINDS: { kind: NotificationChannelKind; title: string; hint: string }[] = [
  {
    kind: "discord",
    title: "Discord",
    hint: "A channel webhook from Server settings → Integrations.",
  },
  { kind: "slack", title: "Slack", hint: "An incoming webhook from a Slack app." },
  {
    kind: "teams",
    title: "Microsoft Teams",
    hint: "A Workflows webhook that posts to a channel.",
  },
  {
    kind: "telegram",
    title: "Telegram",
    hint: "A bot token from @BotFather and the chat to post in.",
  },
  { kind: "email", title: "E-mail", hint: "An SMTP server, sender and recipients." },
  {
    kind: "ntfy",
    title: "ntfy",
    hint: "A topic on ntfy.sh or your own ntfy server, and a token if it asks for one.",
  },
  {
    kind: "gotify",
    title: "Gotify",
    hint: "Your Gotify server and an application token from its Apps page.",
  },
  {
    kind: "pushover",
    title: "Pushover",
    hint: "An application token and your user or group key from pushover.net.",
  },
  {
    kind: "mattermost",
    title: "Mattermost",
    hint: "An incoming webhook from Integrations → Incoming Webhooks.",
  },
  { kind: "webhook", title: "Signed webhook", hint: "Your own endpoint receives signed JSON." },
]

/**
 * The events a channel may choose. What a channel hears about is its
 * configuration, not a reading, so the words carry no status hue (§3): a red
 * "Failed" on a channel whose every message arrived read as a failure.
 */
const EVENTS: { event: NotificationEvent; label: string; hint: string }[] = [
  { event: "run.started", label: "Started", hint: "A build or release begins." },
  { event: "run.succeeded", label: "Succeeded", hint: "The release goes live." },
  {
    event: "run.failed",
    label: "Failed",
    hint: "Includes automatic rollbacks.",
  },
  { event: "run.cancelled", label: "Cancelled", hint: "Includes runs superseded by a newer run." },
]

const DEFAULT_EVENTS: NotificationEvent[] = ["run.succeeded", "run.failed"]

/** What each delivered event announced, as words rather than its wire key. */
const EVENT_WORD: Record<string, string> = {
  "run.started": "Run started",
  "run.succeeded": "Release live",
  "run.failed": "Run failed",
  "run.cancelled": "Cancelled",
  "run.finished": "Run finished",
  "release.rolled_back": "Release rolled back",
  test: "Test message",
  "traffic.firing": "Traffic alert fired",
  "traffic.recovered": "Traffic back to normal",
  "proxy.alert.firing": "Proxy alert fired",
  "proxy.alert.recovered": "Proxy alert resolved",
  "database.alert.firing": "Database alert fired",
  "database.alert.recovered": "Database alert resolved",
  "host.alert.firing": "Host alert fired",
  "host.alert.recovered": "Host alert resolved",
}

/** How the far end answered, as the dispatcher records it. */
const RESPONSE_WORD: Record<string, string> = {
  "2xx": "accepted",
  "4xx": "refused",
  "5xx": "server error",
  network: "unreachable",
  smtp: "mail server",
  sealed: "could not unseal its settings",
  interrupted: "interrupted",
}

// A delivery still pending has no outcome yet, so it is drawn as a run still
// going is: in the brand, not a status hue.
const STRIP_TONE: Record<string, OutcomeTone> = {
  delivered: "success",
  failed: "danger",
  pending: "running",
}

type Security = NonNullable<NotificationChannelConfig["smtpSecurity"]>

const SECURITY: { value: Security; label: string; port: number; hint: string }[] = [
  {
    value: "starttls",
    label: "STARTTLS",
    port: 587,
    hint: "Port 587: the connection is upgraded to TLS before signing in.",
  },
  { value: "tls", label: "TLS", port: 465, hint: "Port 465: TLS from the first byte." },
  {
    value: "none",
    label: "None",
    port: 25,
    hint: "Port 25: an unauthenticated relay on a network you trust. Nothing is encrypted.",
  },
]

// The server keeps a stored value when its field is left blank on edit for
// every webhook URL (Discord, Slack, Mattermost, Teams), every field of ntfy,
// Gotify and Pushover, Telegram's bot token and the SMTP password
// (notifications.go). It keeps nothing else: an e-mail channel's host, sender
// and recipients, and a Telegram chat id, are sent on every write, and a
// signed webhook's URL is never masked, so Edit resends it as read. The kinds
// whose every delivery setting is kept are hidden until replaced, showing
// what the list shows of them, masked.
const ALWAYS_OPEN: NotificationChannelKind[] = ["webhook", "email", "telegram"]
const REENTRY_KINDS: NotificationChannelKind[] = ["email", "telegram"]

/** What a kept channel's stored settings are called, and what the list shows of them. */
const STORED: Partial<Record<NotificationChannelKind, { label: string; hint: string }>> = {
  discord: { label: "Discord webhook URL", hint: "Stored encrypted; the list shows it masked." },
  slack: {
    label: "Slack incoming webhook URL",
    hint: "Stored encrypted; the list shows it masked.",
  },
  mattermost: {
    label: "Mattermost incoming webhook URL",
    hint: "Stored encrypted; the list shows it masked.",
  },
  teams: {
    label: "Teams Workflows webhook URL",
    hint: "Stored encrypted; the list shows its host.",
  },
  ntfy: {
    label: "ntfy server and topic",
    hint: "Stored encrypted; the list hides the topic, which on a public server is the password.",
  },
  gotify: {
    label: "Gotify server",
    hint: "The application token is stored encrypted; the list shows the server only.",
  },
  pushover: {
    label: "Pushover keys",
    hint: "Stored encrypted; the list shows the user key's start.",
  },
}

// The server's own shapes (notifications.go), so a form is refused here, with
// its reason lit beside the field, rather than by a 400 after the press.
const WEBHOOK_ENDPOINT = /^https?:\/\/\S+$/
const TELEGRAM_TOKEN = /^[0-9]{5,}:[A-Za-z0-9_-]{30,}$/
const TELEGRAM_CHAT = /^(-?[0-9]{1,20}|@[A-Za-z0-9_]{5,32})$/
const NTFY_TOPIC = /^[-_A-Za-z0-9]{1,64}$/
const NTFY_TOKEN = /^tk_[A-Za-z0-9]{29}$/
const GOTIFY_TOKEN = /^[A-Za-z0-9._-]{10,64}$/
const PUSHOVER_KEY = /^[A-Za-z0-9]{30}$/
const SMTP_HOST =
  /^([A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*|[0-9a-fA-F:.]+)$/

type Draft = {
  id?: number
  kind: NotificationChannelKind
  name: string
  url: string
  events: string[]
  enabled: boolean
  config: NotificationChannelConfig & { toText: string }
}

function emptyDraft(kind: NotificationChannelKind): Draft {
  return {
    kind,
    name: KINDS.find((item) => item.kind === kind)?.title ?? "Deployment events",
    url: "",
    events: DEFAULT_EVENTS,
    enabled: true,
    config: {
      smtpSecurity: "starttls",
      toText: "",
      // The server ntfy posts to when none is named, written out so it is
      // seen to be the public one.
      serverUrl: kind === "ntfy" ? "https://ntfy.sh" : undefined,
    },
  }
}

function eventLabel(events: string[]) {
  if (!events.length || EVENTS.every(({ event }) => events.includes(event))) return "All run events"
  if (events.length === 1 && events[0] === "run.finished") return "Every outcome"
  return EVENTS.filter((item) => events.includes(item.event))
    .map((item) => item.label)
    .concat(events.includes("run.finished") ? ["Every outcome"] : [])
    .join(", ")
}

function kindTitle(kind: NotificationChannelKind) {
  return KINDS.find((item) => item.kind === kind)?.title ?? kind
}

type WebhookKind = "discord" | "slack" | "mattermost" | "teams"

function parseURL(url: string) {
  try {
    return new URL(url.trim())
  } catch {
    return undefined
  }
}

/**
 * An address that never leaves the machine: the backend shares the host's
 * network, so the server takes plain http to it (notifications.go).
 */
function loopback(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host)
}

/** The service a pasted webhook URL is for, by the server's own rule. */
function webhookShape(url: string): WebhookKind | undefined {
  const parsed = parseURL(url)
  if (!parsed) return undefined
  const host = parsed.hostname.toLowerCase()
  if (
    parsed.protocol === "http:" &&
    loopback(host) &&
    /(^|\/)hooks\/[A-Za-z0-9]{20,64}$/.test(parsed.pathname.replace(/\/+$/, ""))
  )
    return "mattermost"
  if (parsed.protocol !== "https:") return undefined
  const discord = ["discord.com", "discordapp.com"].some(
    (name) => host === name || host.endsWith(`.${name}`),
  )
  if (discord && parsed.pathname.startsWith("/api/webhooks/")) return "discord"
  if (host === "hooks.slack.com" && parsed.pathname.startsWith("/services/")) return "slack"
  const workflows = host.endsWith(".logic.azure.com") || host.endsWith(".powerplatform.com")
  if (workflows && parsed.pathname.includes("/workflows/") && parsed.searchParams.get("sig"))
    return "teams"
  if (/(^|\/)hooks\/[A-Za-z0-9]{20,64}$/.test(parsed.pathname.replace(/\/+$/, "")))
    return "mattermost"
  return undefined
}

/** An Office 365 connector address, which Microsoft stopped delivering to in May 2026. */
function retiredConnector(url: string) {
  const host = parseURL(url)?.hostname.toLowerCase() ?? ""
  return host.endsWith(".webhook.office.com") || host === "outlook.office.com"
}

/**
 * Whether a self-hosted server's address is one the server would take: http
 * or https, with nothing but the address — and https when a token goes with
 * it, unless it is on loopback.
 */
function serverShape(url: string, token: boolean): "ok" | "malformed" | "cleartext" {
  const parsed = parseURL(url)
  if (!parsed || !["http:", "https:"].includes(parsed.protocol) || !parsed.hostname)
    return "malformed"
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return "malformed"
  if (token && parsed.protocol === "http:" && !loopback(parsed.hostname)) return "cleartext"
  return "ok"
}

/** Whether the form holds any delivery setting typed since it opened. */
function typedDelivery(config: Draft["config"]) {
  return [config.webhookUrl, config.serverUrl, config.topic, config.token, config.userKey].some(
    (value) => value?.trim(),
  )
}

/** What a Telegram chat id is, by its shape. */
function chatKind(chat: string) {
  if (chat.startsWith("@")) return "a public channel"
  if (chat.startsWith("-100")) return "a supergroup or channel"
  if (chat.startsWith("-")) return "a group"
  return "a private chat"
}

/** The address in "Deployments <deploys@example.com>", or the line itself. */
function addressOf(line: string) {
  return (/<([^>]*)>\s*$/.exec(line)?.[1] ?? line).trim()
}

function isAddress(line: string) {
  return /^[^\s@<>]+@[^\s@<>]+$/.test(addressOf(line))
}

function recipientsOf(text: string) {
  return text
    .split(/[\n,]/)
    .map((part) => part.trim())
    .filter(Boolean)
}

/**
 * Whether the server would take the form. Every field it requires is checked
 * on every write; only the three it keeps when blank on edit (ALWAYS_OPEN's
 * note) may be left empty there.
 */
function ready(draft: Draft) {
  if (!draft.name.trim()) return false
  const kept = (value: string | undefined, valid: (value: string) => boolean) =>
    value?.trim() ? valid(value.trim()) : Boolean(draft.id)
  const required = (value: string | undefined, valid: (value: string) => boolean) =>
    Boolean(value?.trim()) && valid(value!.trim())
  const config = draft.config
  switch (draft.kind) {
    case "webhook":
      return WEBHOOK_ENDPOINT.test(draft.url.trim())
    case "discord":
    case "slack":
    case "mattermost":
    case "teams":
      return kept(config.webhookUrl, (url) => webhookShape(url) === draft.kind)
    case "ntfy": {
      const token = config.token?.trim() ?? ""
      return (
        kept(config.topic, (topic) => NTFY_TOPIC.test(topic)) &&
        (!token || NTFY_TOKEN.test(token)) &&
        (!config.serverUrl?.trim() || serverShape(config.serverUrl, Boolean(token)) === "ok")
      )
    }
    case "gotify":
      return (
        kept(config.serverUrl, (url) => serverShape(url, true) === "ok") &&
        kept(config.token, (token) => GOTIFY_TOKEN.test(token))
      )
    case "pushover":
      return (
        kept(config.token, (token) => PUSHOVER_KEY.test(token)) &&
        kept(config.userKey, (key) => PUSHOVER_KEY.test(key))
      )
    case "telegram":
      return (
        kept(config.botToken, (token) => TELEGRAM_TOKEN.test(token)) &&
        required(config.chatId, (chat) => TELEGRAM_CHAT.test(chat))
      )
    case "email": {
      const recipients = recipientsOf(config.toText)
      return (
        required(config.smtpHost, (host) => SMTP_HOST.test(host)) &&
        required(config.from, isAddress) &&
        recipients.length >= 1 &&
        recipients.length <= 20 &&
        recipients.every(isAddress)
      )
    }
  }
}

/** A delivery's time within the last day — the window the counts are over. */
function withinDay(iso: string) {
  return Date.now() - Date.parse(iso) < 86_400_000
}

function retryLabel(next: string) {
  const seconds = (Date.parse(next) - Date.now()) / 1000
  // To the minute: a retry is minutes away, and "9m 59s" reads as a countdown.
  return seconds > 45 ? `retrying in ${duration(Math.round(seconds / 60) * 60)}` : "retrying now"
}

/**
 * Every channel's recent log, for the recent messages and the day's counts
 * over them: one read per channel, as a backup job's card reads its own runs.
 * The list itself carries each channel's newest attempt and last fourteen,
 * which is what the cards draw; only the messages themselves
 * need the log behind them.
 */
function useDeliveryLogs(channels: NotificationChannel[] | undefined) {
  const ids = (channels ?? []).map((channel) => channel.id)
  return usePoll(
    async (signal) => {
      const logs = await Promise.all(
        ids.map((id) =>
          get<NotificationDelivery[]>(
            `/deploy/notifications/${id}/deliveries`,
            { limit: 200 },
            signal,
          ),
        ),
      )
      return new Map(ids.map((id, index) => [id, logs[index]]))
    },
    30000,
    [ids.join(",")],
    { enabled: ids.length > 0 },
  )
}

export function NotificationsPage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const channels = usePoll(
    (signal) => get<NotificationChannel[]>("/deploy/notifications", undefined, signal),
    10000,
  )
  const logs = useDeliveryLogs(channels.data)
  // The open form is kept in memory for the tab — memory, because webhook
  // URLs and bot tokens are typed into it — until it is saved or closed.
  const [draft, setDraft] = useMemoryState<Draft | undefined>(
    "deploy.notifications.draft",
    undefined,
  )
  // Discord/Slack's stored address is shown masked on Edit until it is
  // replaced; e-mail and Telegram show their fields regardless (ALWAYS_OPEN).
  const [revealDelivery, setRevealDelivery] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  // A signed webhook's secret, shown once in the sheet that made it.
  const [issued, setIssued] = useState<{ name: string; secret: string }>()
  // Every channel with a test out: two tests to two channels are two flights,
  // and the first to land must not end the second one's.
  const [testing, setTesting] = useState<ReadonlySet<number>>(new Set())
  // A pause or resume in flight: the card says so until the list agrees.
  const [switching, setSwitching] = useState<{ id: number; enabled: boolean }>()
  const [historyId, setHistoryId] = useState<number>()
  const { confirm, dialog } = useConfirm()
  // On a phone the last delivery goes under the name, which otherwise had the
  // width the outcome and the verbs left it. Chosen once, so it is drawn once.
  const wide = useBreakpoint("sm")

  const list = channels.data ?? []
  // The open sheet's log, held here so a test or a pause sent from the sheet
  // re-reads it with the list: the sheet's header and its rows then agree.
  const deliveries = usePoll(
    (signal) =>
      get<NotificationDelivery[]>(
        `/deploy/notifications/${historyId}/deliveries`,
        undefined,
        signal,
      ),
    15000,
    [historyId],
    { enabled: list.some((channel) => channel.id === historyId) },
  )
  // The switch has landed once the list agrees with it (or the channel is
  // gone), whoever changed it — the edit sheet's own switch and another
  // operator's pause both arrive through the list.
  if (
    switching &&
    !list.some((channel) => channel.id === switching.id && channel.enabled !== switching.enabled)
  )
    setSwitching(undefined)
  const refresh = () => {
    channels.refresh()
    logs.refresh()
    deliveries.refresh()
  }

  const closeForm = () => {
    setDraft(undefined)
    setIssued(undefined)
    setError("")
  }

  const save = async () => {
    if (!draft) return
    setSaving(true)
    setError("")
    const to = recipientsOf(draft.config.toText)
    const signsIn = draft.config.smtpSecurity !== "none"
    const body = {
      name: draft.name.trim(),
      kind: draft.kind,
      url: draft.kind === "webhook" ? draft.url.trim() : "",
      events: draft.events,
      enabled: draft.enabled,
      config: {
        webhookUrl: draft.config.webhookUrl?.trim() || undefined,
        botToken: draft.config.botToken?.trim() || undefined,
        chatId: draft.config.chatId?.trim() || undefined,
        smtpHost: draft.config.smtpHost?.trim() || undefined,
        smtpPort: draft.config.smtpPort || undefined,
        // A relay with no TLS takes no sign-in: the server refuses a password
        // in clear text, so a username typed before switching is not sent.
        smtpUsername: (signsIn && draft.config.smtpUsername?.trim()) || undefined,
        smtpPassword: (signsIn && draft.config.smtpPassword) || undefined,
        smtpSecurity: draft.kind === "email" ? draft.config.smtpSecurity : undefined,
        from: draft.config.from?.trim() || undefined,
        to: draft.kind === "email" ? to : undefined,
        serverUrl: draft.config.serverUrl?.trim() || undefined,
        topic: draft.config.topic?.trim() || undefined,
        token: draft.config.token?.trim() || undefined,
        userKey: draft.config.userKey?.trim() || undefined,
      },
    }
    try {
      if (draft.id) {
        await put(`/deploy/notifications/${draft.id}`, body)
        notify.success("Notification channel saved")
        setDraft(undefined)
      } else {
        const result = await post<{ channel: NotificationChannel; secret: string }>(
          "/deploy/notifications",
          body,
        )
        notify.success("Notification channel created")
        // The sheet that made a signed webhook stays open on its secret: a
        // secret shown anywhere else is one read after the task that needed it.
        if (result.secret) setIssued({ name: result.channel.name, secret: result.secret })
        setDraft(undefined)
      }
      refresh()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  const toggle = async (channel: NotificationChannel, enabled: boolean) => {
    setSwitching({ id: channel.id, enabled })
    try {
      await put(`/deploy/notifications/${channel.id}/enabled`, { enabled })
      refresh()
    } catch (caught) {
      setSwitching(undefined)
      notify.error("Could not update the channel", caught)
    }
  }

  const test = async (channel: NotificationChannel) => {
    setTesting((current) => new Set(current).add(channel.id))
    try {
      await post(`/deploy/notifications/${channel.id}/test`, {})
      notify.success(`Test message sent to ${channel.name}`)
    } catch (caught) {
      notify.error("Test delivery failed", caught)
    } finally {
      setTesting((current) => {
        const next = new Set(current)
        next.delete(channel.id)
        return next
      })
      // The attempt is in the log either way: a new square on the strip, and
      // the line to its mark re-toned.
      refresh()
    }
  }

  const remove = (channel: NotificationChannel) =>
    confirm({
      title: `Remove ${channel.name}`,
      confirmLabel: "Remove channel",
      subject: {
        mark: <ChannelTile channel={channel} />,
        name: channel.name,
        facts: (
          <>
            <FormFact label="Delivers to">{kindTitle(channel.kind)}</FormFact>
            {channel.lastDelivery && (
              <FormFact label="Last message">
                {relativeTime(channel.lastDelivery.createdAt)}
              </FormFact>
            )}
          </>
        ),
      },
      description: (
        <p>
          Deployment events and alerts will stop reaching{" "}
          <span className="font-mono wrap-anywhere">{channel.target || channel.url}</span>. This
          also deletes the channel’s delivery history.
        </p>
      ),
      action: async () => {
        await del(`/deploy/notifications/${channel.id}`)
      },
      onDone: () => channels.refresh(),
    })

  const edit = (channel: NotificationChannel) => {
    setRevealDelivery(false)
    setError("")
    setHistoryId(undefined)
    setDraft({
      id: channel.id,
      kind: channel.kind,
      name: channel.name,
      url: channel.kind === "webhook" ? channel.url : "",
      events: channel.events,
      enabled: channel.enabled,
      config: { smtpSecurity: "starttls", toText: "" },
    })
  }

  const add = (kind: NotificationChannelKind) => {
    setError("")
    setDraft(emptyDraft(kind))
  }

  // On a phone the whole card opens history. Sending a real test takes a
  // deliberate press in the menu or in that sheet.
  const verbsFor = (channel: NotificationChannel, where: "card" | "sheet"): Verb[] => {
    const verbs: Verb[] = []
    if (admin) {
      verbs.push({
        key: "test",
        label: "Send test",
        // The server refuses every delivery to a paused channel, so the verb
        // is not offered as though it might work.
        icon: PaperAirplane,
        inline: where === "sheet" || wide,
        progressive: "Sending test…",
        disabled: !channel.enabled || testing.has(channel.id) || switching?.id === channel.id,
        run: () => void test(channel),
      })
      verbs.push({
        key: "edit",
        label: "Edit channel",
        icon: Pencil,
        run: () => edit(channel),
      })
      verbs.push({
        key: "toggle",
        label: channel.enabled ? "Pause channel" : "Resume channel",
        icon: channel.enabled ? Pause : Play,
        progressive: channel.enabled ? "Pausing…" : "Resuming…",
        disabled: switching?.id === channel.id,
        run: () => void toggle(channel, !channel.enabled),
      })
    }
    if (where === "card") {
      verbs.push({
        key: "history",
        label: "Delivery history",
        icon: ClockRewind,
        run: () => setHistoryId(channel.id),
      })
    }
    if (admin) {
      verbs.push({
        key: "remove",
        label: "Remove channel",
        icon: Trash,
        danger: true,
        run: () => remove(channel),
      })
    }
    return verbs
  }

  // What a channel is doing right now, in its verb's own participle (§13: the
  // word is declared once, on the verb).
  const working = (channel: NotificationChannel, verbs: Verb[]) => {
    const participle = (key: string) => verbs.find((verb) => verb.key === key)?.progressive
    return {
      sending: testing.has(channel.id) ? participle("test") : undefined,
      switching: switching?.id === channel.id ? participle("toggle") : undefined,
    }
  }

  const ordered = [...list].sort((a, b) => channelRank(a) - channelRank(b))
  const paused = list.filter((channel) => !channel.enabled).length
  const history = list.find((channel) => channel.id === historyId)
  const historyVerbs = history ? verbsFor(history, "sheet") : []
  const editing = draft?.id ? list.find((channel) => channel.id === draft.id) : undefined

  return (
    <Page rise className="@container">
      <PageContext back={{ href: "/deploy", label: "Deployments" }} title="Notifications" />

      <ChannelIdentity channels={channels} onAdd={admin ? () => add("discord") : undefined} />

      {/* Reserve the messages' column while the channels are being read. */}
      <div
        className={cn(
          "grid min-w-0 items-start gap-6 @5xl:gap-8",
          (channels.loading || list.length > 0) && "@5xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
        )}
      >
        <Panel plain>
          <PanelHeader
            title={admin && channels.data && !list.length ? "Choose a service" : "Channels"}
            count={
              list.length > 0 ? (
                <>
                  {plural(list.length, "channel")}
                  {paused > 0 && ` · ${paused} paused`}
                </>
              ) : undefined
            }
          />
          <PanelBody>
            <Stale
              form="strip"
              subject="channels"
              error={channels.data ? channels.error : undefined}
              onRetry={channels.refresh}
              className="mb-3"
            />
            {channels.error && !channels.data ? (
              <ErrorState
                what="notification channels"
                error={channels.error}
                onRetry={channels.refresh}
              />
            ) : !channels.data ? (
              // Under a card's name its target; on a phone its delivery and events too.
              <ChoiceListSkeleton rows={3} lines={2} band={2} />
            ) : list.length === 0 ? (
              admin ? (
                <FirstChannel onAdd={add} />
              ) : (
                <EmptyNote>Ask an administrator to add the first notification channel.</EmptyNote>
              )
            ) : (
              <ChoiceList aria-label="Notification channels" className="animate-rise">
                {ordered.map((channel) => {
                  const verbs = verbsFor(channel, "card")
                  return (
                    <ChannelCard
                      key={channel.id}
                      channel={channel}
                      verbs={verbs}
                      {...working(channel, verbs)}
                      wide={wide}
                      onOpen={() => setHistoryId(channel.id)}
                    />
                  )
                })}
              </ChoiceList>
            )}
          </PanelBody>
        </Panel>
        {(channels.loading || list.length > 0) && <RecentMessages channels={list} logs={logs} />}
      </div>

      <SidePanel
        open={Boolean(draft) || Boolean(issued)}
        onOpenChange={(open) => !open && !saving && closeForm()}
        title={
          <span className="min-w-0 truncate">
            {issued
              ? `${issued.name} is ready`
              : draft?.id
                ? `Edit ${editing?.name ?? "channel"}`
                : "Add channel"}
          </span>
        }
        description={
          issued
            ? "Copy the signing secret now. It is shown only once."
            : "Choose which run events to send for all projects."
        }
        initialFocus={draft?.id ? "body" : "first"}
        size="md"
        footer={
          issued ? (
            <Button onClick={closeForm}>Done</Button>
          ) : (
            <>
              {error && (
                <FormNote
                  tone="danger"
                  role="alert"
                  className="max-h-24 w-full overflow-y-auto wrap-anywhere"
                >
                  {error}
                </FormNote>
              )}
              <Button variant="outline" onClick={closeForm} disabled={saving}>
                Cancel
              </Button>
              <Button pending={saving} disabled={!draft || !ready(draft)} onClick={save}>
                {draft?.id ? "Save channel" : "Add channel"}
              </Button>
            </>
          )
        }
      >
        {issued ? (
          <SigningSecret secret={issued.secret} />
        ) : (
          draft && (
            <div className="space-y-6" aria-busy={saving}>
              {editing ? (
                <div className="flex min-w-0 items-center gap-3">
                  <ChannelTile channel={editing} />
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-body font-medium wrap-anywhere">{editing.name}</p>
                    <FormFacts>
                      <FormFact label="Delivers to">{kindTitle(editing.kind)}</FormFact>
                      <FormFact label="Added">{calendarDate(editing.createdAt)}</FormFact>
                    </FormFacts>
                  </div>
                </div>
              ) : draft.id ? (
                // A draft kept from an earlier visit, before the list is back:
                // the kind is the draft's own.
                <FormFacts>
                  <FormFact label="Delivers to">{kindTitle(draft.kind)}</FormFact>
                </FormFacts>
              ) : (
                <KindPicker
                  value={draft.kind}
                  // Never carry credentials between services. A custom name
                  // and the decision to start paused belong to the channel.
                  onChange={(kind) =>
                    setDraft({
                      ...emptyDraft(kind),
                      name: draft.name === kindTitle(draft.kind) ? kindTitle(kind) : draft.name,
                      events: draft.events,
                      enabled: draft.enabled,
                    })
                  }
                />
              )}

              <Field
                label="Name"
                htmlFor="notification-name"
                error={!draft.name.trim() && "Enter a channel name."}
              >
                <Input
                  id="notification-name"
                  required
                  value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </Field>

              {draft.id && REENTRY_KINDS.includes(draft.kind) && (
                <FormNote tone="warning">
                  Enter the delivery settings again — the dashboard does not read them back.
                </FormNote>
              )}
              <ChannelFields
                key={draft.kind}
                draft={draft}
                onChange={setDraft}
                stored={editing?.target}
                // A URL already typed stays in view: the draft outlives the
                // page, and the Replace press that opened it does not.
                open={
                  !draft.id ||
                  ALWAYS_OPEN.includes(draft.kind) ||
                  revealDelivery ||
                  typedDelivery(draft.config)
                }
                onReplace={() => setRevealDelivery(true)}
              />

              <ChannelOptions draft={draft} onChange={setDraft} />
            </div>
          )
        )}
      </SidePanel>

      <ChannelSheet
        channel={history}
        deliveries={deliveries}
        verbs={historyVerbs}
        {...(history ? working(history, historyVerbs) : {})}
        onClose={() => setHistoryId(undefined)}
      />
      {dialog}
    </Page>
  )
}

// A channel that has given up on its last message first, then one still
// retrying, then the rest as the server lists them.
const channelRank = (channel: NotificationChannel) =>
  channel.enabled && channel.lastDelivery?.status === "failed"
    ? channel.lastDelivery.nextAttemptAt
      ? 1
      : 0
    : 2

function ChannelIdentity({
  channels,
  onAdd,
}: {
  channels: PollState<NotificationChannel[]>
  onAdd?: () => void
}) {
  const list = channels.data ?? []
  const failing = list.filter((channel) => channelRank(channel) === 0).length
  const retrying = list.filter((channel) => channelRank(channel) === 1).length
  return (
    <IdentityHeader
      label="About notifications"
      title="Notifications"
      fallback={Bell}
      loading={channels.loading}
      oneLine
      facts={
        !channels.loading ? (
          <>
            {channels.error && !channels.data && (
              <Fact className="text-warning">Channels unavailable</Fact>
            )}
            {failing > 0 && (
              <Fact className="text-destructive">{plural(failing, "channel")} failing</Fact>
            )}
            {retrying > 0 && (
              <Fact className="text-warning">{plural(retrying, "channel")} retrying</Fact>
            )}
            {channels.data && list.length === 0 && <Fact>No channels yet</Fact>}
            {list.length > 0 && list.every((channel) => !channel.enabled) && (
              <Fact className="text-warning">All channels paused</Fact>
            )}
            <Fact>All projects</Fact>
            {!onAdd && <Fact>Read only</Fact>}
          </>
        ) : undefined
      }
      {...IdentityVerbs({
        name: "notifications",
        verbs: onAdd
          ? [{ key: "add", label: "Add channel", short: "Add", icon: Plus, run: onAdd }]
          : [],
      })}
    />
  )
}

// The list is the answer at a glance; a channel's sheet holds every attempt.
const RECENT_MESSAGES = 8

/**
 * The messages themselves, newest first across every channel: what each
 * announced and for which run, the channel it went to and how that went. Over
 * them, what was delivered and what was given up on in the last day — the
 * figures the page used to open on, beside the rows they count. A message
 * retried until it went out is one row and counts once, as delivered.
 */
function RecentMessages({
  channels,
  logs,
}: {
  channels: NotificationChannel[]
  logs: ReturnType<typeof useDeliveryLogs>
}) {
  const messages = logs.data
    ? channels
        .flatMap((channel) =>
          latestAttempts(logs.data?.get(channel.id) ?? []).map((delivery) => ({
            channel,
            delivery,
          })),
        )
        .sort((a, b) => b.delivery.createdAt.localeCompare(a.delivery.createdAt))
    : undefined
  const shown = messages?.slice(0, RECENT_MESSAGES) ?? []
  const arrived = useArrivals(shown.map((message) => String(message.delivery.id)))
  const today = messages?.filter((message) => withinDay(message.delivery.createdAt)) ?? []
  const delivered = today.filter((message) => message.delivery.status === "delivered").length
  const failed = today.filter(
    (message) => message.delivery.status === "failed" && !message.delivery.nextAttemptAt,
  ).length
  // Whenever it was first tried: a retry ahead is a message still on its way.
  const retrying = (messages ?? []).filter(
    (message) => message.delivery.status === "failed" && message.delivery.nextAttemptAt,
  ).length

  return (
    <Panel plain>
      <PanelHeader
        title="Recent messages"
        count={
          messages && messages.length > 0 ? (
            <>
              <span className="numeric font-medium text-foreground">{delivered}</span> delivered ·{" "}
              <span
                className={cn(
                  "numeric font-medium",
                  failed > 0 ? "text-destructive" : "text-foreground",
                )}
              >
                {failed}
              </span>{" "}
              failed
              {retrying > 0 && (
                <>
                  {" "}
                  · <span className="numeric font-medium text-foreground">{retrying}</span> retrying
                </>
              )}{" "}
              · last 24h
            </>
          ) : undefined
        }
      />
      <PanelBody>
        <Stale
          form="strip"
          error={messages ? logs.error : undefined}
          subject="recent messages"
          onRetry={logs.refresh}
          className="mb-3"
        />
        {logs.error && !messages ? (
          <ErrorState what="recent messages" error={logs.error} onRetry={logs.refresh} />
        ) : !messages ? (
          <RowsSkeleton rows={RECENT_MESSAGES} />
        ) : shown.length === 0 ? (
          <EmptyNote>No messages sent yet</EmptyNote>
        ) : (
          <RowList aria-label="Recent messages" className="animate-rise">
            {shown.map(({ channel, delivery }) => (
              <AttemptRow
                key={delivery.id}
                delivery={delivery}
                channel={channel}
                arrived={arrived.has(String(delivery.id))}
                wide={false}
              />
            ))}
          </RowList>
        )}
      </PanelBody>
    </Panel>
  )
}

/** The empty page is the sheet's first question: where the first channel goes. */
function FirstChannel({ onAdd }: { onAdd: (kind: NotificationChannelKind) => void }) {
  return (
    <ChoiceGrid
      columns="compact"
      role="group"
      aria-label="Add a channel"
      className="animate-rise gap-2"
    >
      {KINDS.map((item) => (
        <ProductCard
          key={item.kind}
          product={channelProduct(item.kind)}
          fallback={Envelope}
          label={item.title}
          onClick={() => onAdd(item.kind)}
        />
      ))}
    </ChoiceGrid>
  )
}

/** A channel's mark on a tile: its service, or the envelope, dimmed while paused. */
function ChannelTile({
  channel,
  size = "sm",
}: {
  channel: NotificationChannel
  size?: "sm" | "md"
}) {
  const product = channelMark(channel)
  return (
    <span className="relative flex shrink-0">
      <ProductLogo
        id={product}
        size={size}
        fallback={Envelope}
        className={cn(!channel.enabled && "opacity-50 grayscale")}
      />
      {/* A mail service is where the message is sent from; the envelope in
          its corner says it arrives as mail. */}
      {channel.kind === "email" && product && (
        <span
          aria-hidden
          className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-sm border border-hairline bg-background"
        >
          <Envelope className="size-2.5 text-muted-foreground" />
        </span>
      )}
    </span>
  )
}

/**
 * One channel, as a card that opens its sheet: drawn as the service it posts
 * to, named, with the events it hears about and the address it posts at — the
 * literal the server holds — under the name. At its other end are how its
 * last message went, in the colour of what happened, and its last fourteen
 * attempts as a strip — so a channel that has been dropping every other
 * message reads as that before its name is read.
 *
 * One line, so the verbs stand on the card's middle: the events and the strip
 * were a second line under the name, which left the verbs level with the name
 * over an empty corner. The strip keeps fourteen squares' width however few it
 * holds, so down a list the strips are one column and the states end on one
 * edge. A phone has no room for that line and keeps the second one.
 */
function ChannelCard({
  channel,
  verbs,
  sending,
  switching,
  wide,
  onOpen,
}: {
  channel: NotificationChannel
  verbs: Verb[]
  sending?: string
  switching?: string
  wide: boolean
  onOpen: () => void
}) {
  const last = <LastDelivery channel={channel} sending={sending} switching={switching} />
  const strip = (
    <RecentStrip
      recent={channel.recent}
      retrying={
        channel.lastDelivery?.status === "failed" && Boolean(channel.lastDelivery.nextAttemptAt)
      }
    />
  )
  return (
    <ChoiceRow
      leading={<ChannelTile channel={channel} />}
      title={channel.name}
      verb={`Open ${channel.name}`}
      onSelect={onOpen}
      busy={Boolean(sending)}
      description={
        <>
          {wide && `${eventLabel(channel.events)} · `}
          <span className="font-mono">{channel.target || channel.url}</span>
          {channel.via && ` · via ${channel.via}`}
        </>
      }
      trailing={
        wide && (
          <span className="flex items-center gap-4">
            {last}
            <span className="flex w-27.5 justify-end">{strip}</span>
          </span>
        )
      }
      actions={<VerbActions mode="dim" verbs={verbs} menuLabel={`Actions for ${channel.name}`} />}
    >
      {!wide && (
        <div className="flex min-w-0 flex-col gap-2 text-hint text-muted-foreground">
          {/* The strip belongs with the last outcome. The event list gets a
              full line so four selections never push the strip onto a third. */}
          <div className="flex items-center justify-between gap-2 @max-3xs/choice:flex-wrap">
            {last}
            {strip}
          </div>
          <span className="truncate">{eventLabel(channel.events)}</span>
        </div>
      )}
    </ChoiceRow>
  )
}

/**
 * The state word beside a channel's name, in the colour of what last
 * happened — not "Enabled" on every card, which was a column of green words
 * saying nothing about whether a message had arrived.
 */
function LastDelivery({
  channel,
  sending,
  switching,
}: {
  channel: NotificationChannel
  /** The participles of the verbs in flight, from the verbs themselves. */
  sending?: string
  switching?: string
}) {
  if (sending)
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap">
        <StatusDot tone="warning" />
        <TextShimmer>{sending}</TextShimmer>
      </span>
    )
  if (switching)
    return <TextShimmer className="text-xs font-medium whitespace-nowrap">{switching}</TextShimmer>
  if (!channel.enabled) return <Status tone="stopped" label="Paused" />
  const last = channel.lastDelivery
  if (!last)
    return <span className="text-xs whitespace-nowrap text-muted-foreground">never sent</span>
  if (last.status === "pending") return <Status tone="warning" label="sending" />
  if (last.status === "delivered")
    return <Status tone="running" label={`delivered ${relativeTime(last.createdAt)}`} />
  if (last.nextAttemptAt) return <Status tone="warning" label={retryLabel(last.nextAttemptAt)} />
  return <Status tone="danger" label={`failed ${relativeTime(last.createdAt)}`} />
}

/**
 * A channel's last fourteen attempts, oldest first, as the list reports them.
 * The newest is the channel's last delivery, so when that one failed with a
 * retry still ahead its square is amber, as the words beside the name are.
 */
function RecentStrip({ recent, retrying }: { recent?: NotificationOutcome[]; retrying: boolean }) {
  if (!recent || recent.length === 0) return null
  const failed = recent.filter((outcome) => outcome.status === "failed").length - (retrying ? 1 : 0)
  return (
    <OutcomeStrip
      label={`Last ${plural(recent.length, "delivery", "deliveries")}: ${failed} failed${retrying ? ", 1 retrying" : ""}`}
      items={recent.map((outcome, index) => {
        const retry = retrying && index === recent.length - 1
        return {
          key: `${outcome.createdAt}-${index}`,
          tone: retry ? "warning" : (STRIP_TONE[outcome.status] ?? "muted"),
          title: `${outcome.test ? "test · " : ""}${retry ? "retrying" : outcome.status} · ${relativeTime(outcome.createdAt)}`,
        }
      })}
    />
  )
}

/** A failed attempt with a retry ahead is still being worked on, not given up on. */
function attemptTone(delivery: NotificationDelivery): OutcomeTone {
  return delivery.status === "failed" && delivery.nextAttemptAt
    ? "warning"
    : (STRIP_TONE[delivery.status] ?? "muted")
}

/** One attempt's outcome, in the words and colour of what happened to it. */
function DeliveryStatus({ delivery }: { delivery: NotificationDelivery }) {
  if (delivery.status === "delivered") return <Status tone="running" label="Delivered" />
  if (delivery.status === "pending") return <Status tone="warning" label="Sending" />
  if (delivery.nextAttemptAt)
    return <Status tone="warning" label={retryLabel(delivery.nextAttemptAt)} />
  return <Status tone="danger" label="Failed" />
}

function dayOf(iso: string) {
  const day = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((day(new Date()) - day(new Date(iso))) / 86_400_000)
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : calendarDate(iso)
}

/**
 * A channel's own sheet: what it is — its service, where it posts, what it
 * hears about, how its last message went — then its attempts, counted, as a
 * strip, and one by one under the day they were made. An attempt that
 * announced a run names the project and run and opens it.
 */
function ChannelSheet({
  channel,
  deliveries,
  verbs,
  sending,
  switching,
  onClose,
}: {
  channel?: NotificationChannel
  /** The channel's log, read by the page so its refresh reaches it. */
  deliveries: ReturnType<typeof usePoll<NotificationDelivery[]>>
  verbs: Verb[]
  sending?: string
  switching?: string
  onClose: () => void
}) {
  const wide = useBreakpoint("sm")
  const log = deliveries.data ?? []
  const arrived = useArrivals(log.map((delivery) => String(delivery.id)))
  const days: { label: string; rows: NotificationDelivery[] }[] = []
  for (const delivery of log) {
    const label = dayOf(delivery.createdAt)
    const day = days.at(-1)
    if (day?.label === label) day.rows.push(delivery)
    else days.push({ label, rows: [delivery] })
  }
  const delivered = log.filter((delivery) => delivery.status === "delivered").length
  // An attempt with a retry ahead has not been given up on.
  const retrying = log.filter(
    (delivery) => delivery.status === "failed" && delivery.nextAttemptAt,
  ).length
  const failed = log.filter((delivery) => delivery.status === "failed").length - retrying
  const oldestFirst = [...log].reverse()
  // A phone has room for about forty squares; the rest are in the rows below.
  const strip = wide ? oldestFirst : oldestFirst.slice(-36)

  return (
    <SidePanel
      open={Boolean(channel)}
      onOpenChange={(open) => !open && onClose()}
      title={
        <span className="min-w-0 truncate">
          {channel ? `${channel.name} · history` : "History"}
        </span>
      }
      description="Recent delivery attempts for this channel."
      initialFocus="body"
      size="md"
      actions={
        channel &&
        verbs.length > 0 && (
          <VerbBar verbs={verbs} menuLabel={`Actions for ${channel.name} in its sheet`} />
        )
      }
    >
      {channel && (
        <div className="space-y-6">
          <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
            <ChannelTile channel={channel} size="md" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-title font-semibold tracking-tight">{kindTitle(channel.kind)}</p>
              <p className="font-mono text-hint wrap-anywhere text-muted-foreground">
                {channel.target || channel.url}
                {channel.via && ` · via ${channel.via}`}
              </p>
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-hint text-muted-foreground">
                <span>{eventLabel(channel.events)}</span>
                <span>added {calendarDate(channel.createdAt)}</span>
              </div>
            </div>
            {/* On the title's 22px line: a flex box drops the block's 16px
                strut, which had set the 12px state four pixels below it. */}
            <span className="flex max-sm:basis-full max-sm:pl-13 sm:pt-1">
              <LastDelivery channel={channel} sending={sending} switching={switching} />
            </span>
          </div>

          <Stale
            form="strip"
            error={deliveries.data ? deliveries.error : undefined}
            subject="delivery history"
            onRetry={deliveries.refresh}
          />
          {deliveries.error && !deliveries.data ? (
            <ErrorState
              what="delivery history"
              error={deliveries.error}
              onRetry={deliveries.refresh}
            />
          ) : deliveries.loading && !deliveries.data ? (
            <RowsSkeleton rows={3} />
          ) : log.length === 0 ? (
            <EmptyNote>No deliveries have been attempted yet.</EmptyNote>
          ) : (
            <>
              <div className="space-y-2">
                <p className="numeric text-hint text-muted-foreground">
                  <span className="numeric font-medium text-foreground">{delivered}</span> delivered
                  ·{" "}
                  <span
                    className={cn(
                      "font-medium",
                      failed > 0 ? "text-destructive" : "text-foreground",
                    )}
                  >
                    {failed}
                  </span>{" "}
                  failed
                  {retrying > 0 && (
                    <>
                      {" "}
                      · <span className="font-medium text-warning">{retrying}</span> retrying
                    </>
                  )}{" "}
                  · {plural(log.length, "attempt")}
                </p>
                <OutcomeStrip
                  label={`Last ${plural(strip.length, "attempt")}`}
                  items={strip.map((delivery) => ({
                    key: String(delivery.id),
                    tone: attemptTone(delivery),
                    title: `${EVENT_WORD[delivery.event] ?? delivery.event} · ${delivery.status === "failed" && delivery.nextAttemptAt ? "retrying" : delivery.status} · ${relativeTime(delivery.createdAt)}`,
                  }))}
                />
              </div>

              {/* A plain panel's ground, so the rows bleed to the sheet's own
                  edge the way they do on a page. */}
              <Panel plain className="space-y-4">
                {days.map((day) => (
                  <section key={day.label} className="space-y-1">
                    <GroupRule label={day.label} count={day.rows.length} />
                    <RowList aria-label={`Delivery attempts, ${day.label}`}>
                      {day.rows.map((delivery) => (
                        <AttemptRow
                          key={delivery.id}
                          delivery={delivery}
                          arrived={arrived.has(String(delivery.id))}
                          wide={wide}
                        />
                      ))}
                    </RowList>
                  </section>
                ))}
              </Panel>
            </>
          )}
        </div>
      )}
    </SidePanel>
  )
}

/**
 * One attempt: what it announced, as words, and which run; when, which try it
 * was and how the far end answered; and its outcome. The wire key stays at the
 * edge as the literal a receiver matches on. Outside a channel's own sheet the
 * row says which channel it went to, by its mark and its name.
 */
function AttemptRow({
  delivery,
  channel,
  arrived,
  wide,
}: {
  delivery: NotificationDelivery
  channel?: NotificationChannel
  arrived: boolean
  wide: boolean
}) {
  const event = EVENT_WORD[delivery.event] ?? delivery.event
  const run = delivery.projectName
    ? ` · ${delivery.projectName} #${delivery.runNumber}`
    : delivery.runId
      ? ` · run ${delivery.runId}`
      : ""
  return (
    <Row
      href={
        delivery.projectId && delivery.runId
          ? `/deploy/${delivery.projectId}/runs/${delivery.runId}`
          : undefined
      }
      className={cn(arrived && "animate-rise")}
      // The event is not the row's state: the one coloured mark on the row
      // is its outcome at the edge (§4).
      leading={channel && <ChannelGlyph channel={channel} />}
      title={`${event}${run}`}
      subtitle={[
        channel?.name,
        relativeTime(delivery.createdAt),
        retryAttempt(delivery),
        delivery.status === "delivered" && delivery.responseClass === "2xx"
          ? undefined
          : (RESPONSE_WORD[delivery.responseClass] ?? (delivery.responseClass || "—")),
      ]
        .filter(Boolean)
        .join(" · ")}
      trailing={
        <>
          {wide && <Tag mono>{delivery.event}</Tag>}
          <DeliveryStatus delivery={delivery} />
        </>
      }
    />
  )
}

/**
 * The ten kinds as the services they are, picked by their marks (§16: a
 * choice between kinds is a grid, and a card you pick has the lit edge). Two
 * across a phone and three across the sheet, whose width does not follow the
 * viewport's.
 */
function KindPicker({
  value,
  onChange,
}: {
  value: NotificationChannelKind
  onChange: (kind: NotificationChannelKind) => void
}) {
  return (
    <FormSection title="Deliver to">
      <ChoiceGrid
        columns="compact"
        mode="single"
        label="Deliver to"
        className="gap-2 xl:grid-cols-3"
      >
        {KINDS.map((item) => (
          <ProductCard
            key={item.kind}
            product={channelProduct(item.kind)}
            fallback={Envelope}
            label={item.title}
            selected={value === item.kind}
            onClick={() => value !== item.kind && onChange(item.kind)}
          />
        ))}
      </ChoiceGrid>
      {/* The logo and the name are the choice; where to find the address is
          worth the whole sentence, once, for the kind that is chosen. */}
      <FormNote>{KINDS.find((item) => item.kind === value)?.hint}</FormNote>
    </FormSection>
  )
}

function ChannelOptions({ draft, onChange }: { draft: Draft; onChange: (draft: Draft) => void }) {
  // Empty means all events. Older channels stored all terminal outcomes
  // as run.finished. Keep the stored representation until the operator edits it.
  const selected = EVENTS.filter(
    ({ event }) =>
      !draft.events.length ||
      draft.events.includes(event) ||
      (event !== "run.started" && draft.events.includes("run.finished")),
  ).map(({ event }) => event)
  return (
    <>
      <FormSection title="Run events" actions={<FormNote>All projects</FormNote>}>
        <OptionList>
          {EVENTS.map(({ event, label, hint }) => (
            <OptionRow
              key={event}
              title={label}
              hint={hint}
              checked={selected.includes(event)}
              onCheckedChange={(checked) =>
                onChange({
                  ...draft,
                  events: checked
                    ? [...selected, event]
                    : selected.filter((item) => item !== event),
                })
              }
            />
          ))}
        </OptionList>
        {selected.length === 1 && (
          <FormNote tone="warning">
            Turning off the last event selects all four. Pause delivery below to stop messages.
          </FormNote>
        )}
        <FormNote>Alert rules choose their channels separately.</FormNote>
      </FormSection>
      <FormSection title="Delivery">
        <OptionRow
          title="Enable delivery"
          hint="When paused, the channel keeps its settings and history but sends no messages."
          checked={draft.enabled}
          onCheckedChange={(enabled) => onChange({ ...draft, enabled })}
        />
      </FormSection>
    </>
  )
}

/**
 * The fields the chosen kind takes, each reading what is typed against the
 * server's own rule and lighting it once it is met: a Discord address that is
 * a Discord webhook, a bot token and the bot it names, a chat id and the kind
 * of chat its shape says it is, the recipients as people.
 */
function ChannelFields({
  draft,
  onChange,
  stored: storedTarget,
  open,
  onReplace,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  /** The masked address the list reports, shown until it is replaced. */
  stored?: string
  open: boolean
  onReplace: () => void
}) {
  const config = (patch: Partial<Draft["config"]>) =>
    onChange({ ...draft, config: { ...draft.config, ...patch } })
  const keepHint = draft.id ? "Leave blank to keep the stored value." : undefined
  switch (draft.kind) {
    case "webhook": {
      const receiver = webhookProduct(draft.url)
      return (
        <Field
          label="Endpoint URL"
          htmlFor="notification-url"
          hint="Receives signed JSON. The endpoint is visible in the channel list."
          error={
            draft.url.trim() &&
            !WEBHOOK_ENDPOINT.test(draft.url.trim()) &&
            "Enter a full HTTP or HTTPS address."
          }
        >
          <InputGroup>
            <InputGroupAddon>
              <ProductGlyph id={receiver ?? "webhook"} />
            </InputGroupAddon>
            <InputGroupInput
              id="notification-url"
              type="url"
              required
              placeholder="https://hooks.example.com/deploy"
              value={draft.url}
              onChange={(event) => onChange({ ...draft, url: event.target.value })}
              autoComplete="off"
              spellCheck={false}
            />
          </InputGroup>
        </Field>
      )
    }
    case "discord":
    case "slack":
    case "mattermost":
    case "teams":
    case "ntfy":
    case "gotify":
    case "pushover": {
      const stored = STORED[draft.kind]!
      if (!open)
        return (
          // The stored address is a reading, not a field: nothing here takes
          // input until the reader chooses to replace it.
          <FormSection
            title={stored.label}
            actions={
              <Button
                size="sm"
                variant="outline"
                aria-label="Replace delivery settings"
                onClick={onReplace}
              >
                Replace
              </Button>
            }
          >
            {storedTarget && <p className="font-mono text-body wrap-anywhere">{storedTarget}</p>}
            <FormNote>{stored.hint}</FormNote>
          </FormSection>
        )
      if (draft.kind === "ntfy" || draft.kind === "gotify" || draft.kind === "pushover")
        return <PushFields draft={draft} onChange={onChange} keepHint={keepHint} />
      return (
        <WebhookField draft={draft} kind={draft.kind} onChange={onChange} keepHint={keepHint} />
      )
    }
    case "telegram": {
      const token = draft.config.botToken?.trim() ?? ""
      const chat = draft.config.chatId?.trim() ?? ""
      return (
        <>
          <Field
            label="Bot token"
            htmlFor="notification-bot-token"
            hint={`From @BotFather. Add the bot to the chat first.${keepHint ? ` ${keepHint}` : ""}`}
          >
            <SecretInput
              id="notification-bot-token"
              label="bot token"
              product="telegram"
              required={!draft.id}
              placeholder="123456789:AA…"
              value={draft.config.botToken ?? ""}
              onChange={(botToken) => config({ botToken })}
            />
            {token && (
              <FieldChecks>
                {/* The id before the colon is the bot's, and is not the secret. */}
                <FieldCheck met={TELEGRAM_TOKEN.test(token)}>
                  {TELEGRAM_TOKEN.test(token)
                    ? `bot ${token.split(":")[0]}`
                    : "digits, a colon, then the bot's secret"}
                </FieldCheck>
              </FieldChecks>
            )}
          </Field>
          <Field label="Chat id" htmlFor="notification-chat-id">
            <Input
              id="notification-chat-id"
              required
              placeholder="-1001234567890 or @channel"
              value={draft.config.chatId ?? ""}
              onChange={(event) => config({ chatId: event.target.value })}
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
            />
            {chat && (
              <FieldChecks>
                <FieldCheck met={TELEGRAM_CHAT.test(chat)}>
                  {TELEGRAM_CHAT.test(chat) ? chatKind(chat) : "a numeric id or an @name"}
                </FieldCheck>
              </FieldChecks>
            )}
          </Field>
        </>
      )
    }
    case "email":
      return <MailFields draft={draft} onChange={onChange} keepHint={keepHint} />
  }
}

const WEBHOOK_FIELD: Record<WebhookKind, { label: string; placeholder: string; hint: string }> = {
  discord: {
    label: "Discord webhook URL",
    placeholder: "https://discord.com/api/webhooks/…",
    hint: "The URL is stored encrypted and shown masked afterwards.",
  },
  slack: {
    label: "Slack incoming webhook URL",
    placeholder: "https://hooks.slack.com/services/…",
    hint: "The URL is stored encrypted and shown masked afterwards.",
  },
  mattermost: {
    label: "Mattermost incoming webhook URL",
    placeholder: "https://chat.example.com/hooks/…",
    hint: "The URL is stored encrypted and shown masked afterwards. Plain http is taken on this server's own loopback only.",
  },
  teams: {
    label: "Teams Workflows webhook URL",
    placeholder: "https://….logic.azure.com/workflows/…",
    hint: "From the channel's Workflows: the “Post to a channel when a webhook request is received” template, once saved. Only its host is shown afterwards.",
  },
}

/**
 * One webhook URL that is itself the credential — Discord's, Slack's,
 * Mattermost's or a Teams workflow's — read against the server's rule as it
 * is pasted, and named for the service it is when it is another's.
 */
function WebhookField({
  draft,
  kind,
  onChange,
  keepHint,
}: {
  draft: Draft
  kind: WebhookKind
  onChange: (draft: Draft) => void
  keepHint?: string
}) {
  const field = WEBHOOK_FIELD[kind]
  const title = kindTitle(kind)
  const url = draft.config.webhookUrl ?? ""
  const shape = webhookShape(url)
  const other = shape && shape !== kind ? kindTitle(shape) : undefined
  const error = other
    ? draft.id
      ? `That is a ${other} address. This channel posts to ${title}.`
      : `That is a ${other} address. Choose ${other} above.`
    : kind === "teams" && retiredConnector(url)
      ? "That is an Office 365 connector, which Teams stopped delivering to in May 2026. Create a Workflows webhook in the channel instead."
      : url.trim() && shape !== kind
        ? `Enter a valid ${title} webhook URL.`
        : undefined
  return (
    <Field
      label={field.label}
      htmlFor="notification-webhook"
      hint={`${field.hint}${keepHint ? ` ${keepHint}` : ""}`}
      error={error}
    >
      <SecretInput
        id="notification-webhook"
        label="webhook address"
        product={channelProduct(kind)}
        required={!draft.id}
        inputMode="url"
        placeholder={field.placeholder}
        value={url}
        onChange={(webhookUrl) => onChange({ ...draft, config: { ...draft.config, webhookUrl } })}
      />
      {shape === kind && (
        <FieldChecks>
          <FieldCheck met>{title} webhook</FieldCheck>
        </FieldChecks>
      )}
    </Field>
  )
}

/** A credential stays masked until the operator chooses to read it. */
function SecretInput({
  id,
  label,
  value,
  placeholder,
  product,
  required,
  inputMode,
  onChange,
}: {
  id: string
  label: string
  value: string
  placeholder?: string
  product?: string
  required?: boolean
  inputMode?: "url"
  onChange: (value: string) => void
}) {
  const [shown, setShown] = useState(false)
  return (
    <InputGroup>
      {product && (
        <InputGroupAddon>
          <ProductGlyph id={product} />
        </InputGroupAddon>
      )}
      <InputGroupInput
        id={id}
        required={required}
        inputMode={inputMode}
        type={shown ? "text" : "password"}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        spellCheck={false}
        className={cn(shown && "font-mono")}
      />
      <InputGroupAddon align="inline-end" className="gap-0 p-0">
        <InputGroupToggle
          icon={shown ? EyeOff : Eye}
          label="Show"
          aria-label={`Show ${label}`}
          pressed={shown}
          onPressedChange={setShown}
        />
      </InputGroupAddon>
    </InputGroup>
  )
}

/** A topic nobody would guess: on ntfy.sh it is all that keeps the messages private. */
function randomTopic() {
  const alphabet = "abcdefghijkmnopqrstuvwxyz23456789"
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  return `jd-${Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("")}`
}

/**
 * The push services a phone subscribes to. ntfy is a server and a topic, with
 * a token for a server that asks for one; Gotify a server and an application
 * token; Pushover two keys. Each is read against the server's rule as it is
 * typed, and a token bound for a server over plain http is named before the
 * press, not refused after it.
 */
function PushFields({
  draft,
  onChange,
  keepHint,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  keepHint?: string
}) {
  const config = (patch: Partial<Draft["config"]>) =>
    onChange({ ...draft, config: { ...draft.config, ...patch } })
  const server = draft.config.serverUrl?.trim() ?? ""
  const token = draft.config.token?.trim() ?? ""
  const keep = keepHint ? ` ${keepHint}` : ""
  const serverField = (label: string, placeholder: string, hint: string) => {
    const shape = server ? serverShape(server, draft.kind === "gotify" || Boolean(token)) : "ok"
    return (
      <Field
        label={label}
        htmlFor="notification-server"
        hint={`${hint}${keep}`}
        error={
          shape === "malformed"
            ? "Enter an HTTP or HTTPS address without credentials, a query or a fragment."
            : shape === "cleartext"
              ? "A token is not sent over plain http. Use HTTPS or a loopback address."
              : undefined
        }
      >
        <InputGroup>
          <InputGroupAddon>
            <ProductGlyph id={draft.kind} />
          </InputGroupAddon>
          <InputGroupInput
            id="notification-server"
            type="url"
            required={draft.kind === "gotify" && !draft.id}
            placeholder={placeholder}
            value={draft.config.serverUrl ?? ""}
            onChange={(event) => config({ serverUrl: event.target.value })}
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
      </Field>
    )
  }
  switch (draft.kind) {
    case "ntfy": {
      const topic = draft.config.topic?.trim() ?? ""
      const publicServer = (parseURL(server || "https://ntfy.sh")?.hostname ?? "") === "ntfy.sh"
      return (
        <>
          {serverField("Server", "https://ntfy.sh", "ntfy.sh, or the address of your own server.")}
          <Field
            label="Topic"
            htmlFor="notification-topic"
            hint={`${
              publicServer
                ? "On ntfy.sh anyone who knows the topic reads every message, so make it one nobody would guess."
                : "Subscribe to the same topic in the ntfy app."
            }${keep}`}
          >
            <InputGroup>
              <InputGroupInput
                id="notification-topic"
                required={!draft.id}
                placeholder="jd-deploys-…"
                value={draft.config.topic ?? ""}
                onChange={(event) => config({ topic: event.target.value })}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
              />
              <InputGroupAddon align="inline-end" className="gap-0 p-0">
                <InputGroupButton
                  aria-label="Generate a topic"
                  onClick={() => config({ topic: randomTopic() })}
                >
                  Generate
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            {topic && (
              <FieldChecks>
                <FieldCheck met={NTFY_TOPIC.test(topic)}>
                  {NTFY_TOPIC.test(topic)
                    ? `${topic.length} characters`
                    : "letters, digits, - and _ only, up to 64"}
                </FieldCheck>
              </FieldChecks>
            )}
          </Field>
          <Field
            label="Access token"
            htmlFor="notification-token"
            hint={`Only for a server that asks for sign-in: create one under Account → Access tokens, or with ntfy token add.${keep}`}
          >
            <SecretInput
              id="notification-token"
              label="access token"
              placeholder="tk_…"
              value={draft.config.token ?? ""}
              onChange={(value) => config({ token: value })}
            />
            {token && (
              <FieldChecks>
                <FieldCheck met={NTFY_TOKEN.test(token)}>
                  {NTFY_TOKEN.test(token) ? "access token" : "tk_ and 29 letters or digits"}
                </FieldCheck>
              </FieldChecks>
            )}
          </Field>
        </>
      )
    }
    case "gotify":
      return (
        <>
          {serverField(
            "Server",
            "https://gotify.example.com",
            "The address your Gotify app connects to.",
          )}
          <Field
            label="Application token"
            htmlFor="notification-token"
            hint={`From Apps → Create application on the Gotify server.${keep}`}
          >
            <SecretInput
              id="notification-token"
              label="application token"
              required={!draft.id}
              value={draft.config.token ?? ""}
              onChange={(value) => config({ token: value })}
            />
            {token && (
              <FieldChecks>
                <FieldCheck met={GOTIFY_TOKEN.test(token)}>
                  {GOTIFY_TOKEN.test(token)
                    ? "application token"
                    : "an application token, not a client's"}
                </FieldCheck>
              </FieldChecks>
            )}
          </Field>
        </>
      )
    case "pushover": {
      const user = draft.config.userKey?.trim() ?? ""
      return (
        <>
          <Field
            label="Application token"
            htmlFor="notification-token"
            hint={`From Create an Application/API Token on pushover.net.${keep}`}
          >
            <SecretInput
              id="notification-token"
              label="application token"
              required={!draft.id}
              product="pushover"
              value={draft.config.token ?? ""}
              onChange={(value) => config({ token: value })}
            />
            {token && (
              <FieldChecks>
                <FieldCheck met={PUSHOVER_KEY.test(token)}>
                  {PUSHOVER_KEY.test(token) ? "application token" : "30 letters and digits"}
                </FieldCheck>
              </FieldChecks>
            )}
          </Field>
          <Field
            label="User or group key"
            htmlFor="notification-user-key"
            hint={`Your user key from pushover.net, or a delivery group's. Failures and alerts are sent at high priority, which sounds through quiet hours.${keep}`}
          >
            <SecretInput
              id="notification-user-key"
              label="user key"
              required={!draft.id}
              value={draft.config.userKey ?? ""}
              onChange={(value) => config({ userKey: value })}
            />
            {user && (
              <FieldChecks>
                <FieldCheck met={PUSHOVER_KEY.test(user)}>
                  {PUSHOVER_KEY.test(user) ? "user key" : "30 letters and digits"}
                </FieldCheck>
              </FieldChecks>
            )}
          </Field>
        </>
      )
    }
  }
  return null
}

/**
 * An SMTP server and a message. Security is three words side by side rather
 * than a select, and the sign-in fields close while it is None — the server
 * refuses a password in clear text, so the form does not invite one. The
 * recipients are drawn as people as they are typed, and a line that is not
 * an address is named.
 */
function MailFields({
  draft,
  onChange,
  keepHint,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  keepHint?: string
}) {
  const [shown, setShown] = useState(false)
  const config = (patch: Partial<Draft["config"]>) =>
    onChange({ ...draft, config: { ...draft.config, ...patch } })
  const security = SECURITY.find((item) => item.value === (draft.config.smtpSecurity ?? "starttls"))
  const plain = security?.value === "none"
  const host = draft.config.smtpHost?.trim() ?? ""
  const service = mailProduct(host)
  const from = draft.config.from?.trim() ?? ""
  const recipients = recipientsOf(draft.config.toText)
  // One mark per person: an address typed twice is still one recipient.
  const people = [...new Set(recipients.filter(isAddress).map(addressOf))]
  const wrong = recipients.find((line) => !isAddress(line))
  return (
    <>
      <FormSection title="Mail server">
        <FieldRow className="sm:grid-cols-[minmax(0,1fr)_7rem]">
          <Field
            label="SMTP host"
            htmlFor="notification-smtp-host"
            error={host && !SMTP_HOST.test(host) && "Enter a hostname or IP address."}
          >
            <InputGroup>
              <InputGroupAddon>
                {service ? <ProductGlyph id={service} /> : <Envelope aria-hidden />}
              </InputGroupAddon>
              <InputGroupInput
                id="notification-smtp-host"
                required
                placeholder="smtp.example.com"
                value={draft.config.smtpHost ?? ""}
                onChange={(event) => config({ smtpHost: event.target.value })}
                autoComplete="off"
                spellCheck={false}
              />
            </InputGroup>
          </Field>
          <Field label="Port" htmlFor="notification-smtp-port">
            <Input
              id="notification-smtp-port"
              type="number"
              min={1}
              max={65535}
              placeholder={String(security?.port ?? 587)}
              value={draft.config.smtpPort ?? ""}
              onChange={(event) =>
                config({ smtpPort: event.target.value ? Number(event.target.value) : undefined })
              }
            />
          </Field>
        </FieldRow>
        <Field label="Security" hint={security?.hint}>
          <Segments
            label="Security"
            size="field"
            value={security?.value ?? ""}
            options={SECURITY.map((item) => ({ value: item.value, label: item.label }))}
            onChange={(next: Security) => config({ smtpSecurity: next })}
            fill
          />
        </Field>
        <FieldRow>
          <Field
            label="Username"
            htmlFor="notification-smtp-username"
            hint={plain ? "Sign-in needs STARTTLS or TLS." : undefined}
          >
            <Input
              id="notification-smtp-username"
              value={draft.config.smtpUsername ?? ""}
              onChange={(event) => config({ smtpUsername: event.target.value })}
              disabled={plain}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field
            label="Password"
            htmlFor="notification-smtp-password"
            hint={plain ? undefined : keepHint}
          >
            {/* Dimmed once, border and all, as the username beside it is: the
                controls inside drop their own disabled dimming. */}
            <InputGroup className={cn(plain && "opacity-50 [&_:disabled]:opacity-100")}>
              <InputGroupInput
                id="notification-smtp-password"
                type={shown ? "text" : "password"}
                value={draft.config.smtpPassword ?? ""}
                onChange={(event) => config({ smtpPassword: event.target.value })}
                disabled={plain}
                autoComplete="new-password"
              />
              <InputGroupAddon align="inline-end" className="gap-0 p-0">
                <InputGroupToggle
                  icon={shown ? EyeOff : Eye}
                  label="Show"
                  aria-label="Show password"
                  pressed={shown}
                  onPressedChange={setShown}
                  disabled={plain}
                />
              </InputGroupAddon>
            </InputGroup>
          </Field>
        </FieldRow>
      </FormSection>

      <FormSection title="Message">
        <Field
          label="From"
          htmlFor="notification-from"
          error={from && !isAddress(from) && "Enter a sender address."}
        >
          <Input
            id="notification-from"
            required
            inputMode="email"
            placeholder="Deployments <deploys@example.com>"
            value={draft.config.from ?? ""}
            onChange={(event) => config({ from: event.target.value })}
            autoComplete="off"
          />
        </Field>
        <Field
          label="Recipients"
          htmlFor="notification-to"
          error={
            wrong
              ? `Check recipient ${recipients.indexOf(wrong) + 1}. Enter a valid address.`
              : recipients.length > 20
                ? `Enter up to 20 addresses. You listed ${recipients.length}.`
                : undefined
          }
          hint={`One address per line, up to twenty.${draft.id ? " Recipients replace the stored list when saved." : ""}`}
        >
          <Textarea
            id="notification-to"
            required
            inputMode="email"
            placeholder={"ops@example.com\nteam@example.com"}
            value={draft.config.toText}
            onChange={(event) => config({ toText: event.target.value })}
            className="min-h-20"
            spellCheck={false}
          />
        </Field>
        {people.length > 0 && (
          <p
            aria-live="polite"
            className="flex flex-wrap items-center gap-1.5 text-hint text-muted-foreground"
          >
            <span className="numeric mr-1">{plural(people.length, "recipient")}</span>
            {people.slice(0, 12).map((address) => (
              <span key={address} title={address} className="flex">
                <InitialsMark name={address} size="xs" />
              </span>
            ))}
            {people.length > 12 && <span className="numeric">+{people.length - 12}</span>}
          </p>
        )}
      </FormSection>
    </>
  )
}

/**
 * A signed webhook's secret, once, in the sheet that made it — with how a
 * receiver checks a request against it, which is the one thing the secret is
 * for (the API key dialog's shape: the key, and the command that uses it).
 */
function SigningSecret({ secret }: { secret: string }) {
  // The command names the secret by a variable rather than carrying it, so
  // pasting it does not put the secret in shell history or `ps` a second time.
  const verify = `openssl dgst -sha256 -hmac "$JD_SIGNING_SECRET" < body.json`
  return (
    <div className="space-y-5">
      <Field
        label="Signing secret"
        hint="Copy it now. It is sealed on this server and cannot be shown again."
        trailing={
          <Button
            size="xs"
            variant="outline"
            aria-label="Copy signing secret"
            onClick={() => void copyText(secret, "Secret copied")}
          >
            <Copy />
            Copy
          </Button>
        }
      >
        <Well className="break-all select-all">{secret}</Well>
      </Field>
      <Field
        label="Verify it"
        hint="Every request carries X-JD-Signature-256: sha256= and this digest of its raw body, with the secret exported as JD_SIGNING_SECRET."
        trailing={
          <Button
            size="xs"
            variant="outline"
            aria-label="Copy verify command"
            onClick={() => void copyText(verify, "Command copied")}
          >
            <Copy />
            Copy
          </Button>
        }
      >
        <Well className="break-all">{verify}</Well>
      </Field>
    </div>
  )
}
