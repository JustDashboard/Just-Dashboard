"use client"

import { useRef, useState } from "react"
import Link from "@/components/link"
import {
  Cross,
  LockOpen,
  SecureConnection,
  SettingsSliders,
  Shield,
  Slash,
} from "@/components/icons"
import { notify } from "@/lib/toast"
import { get, post } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { Fail2banJail, JailConfig, JailParamResult, JailPolicy } from "@/lib/types"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { Detail, DetailList } from "@/components/detail-list"
import { Panel } from "@/components/panel"
import { Section } from "@/components/section"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  policyWords,
  readsNothing,
  spanWords,
  watchWords,
} from "@/components/security/intrusion-model"
import { LoadingRows } from "@/components/loading"
import { ProductLogo } from "@/components/product-logo"
import { jailProduct } from "@/components/security/marks"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { IconAction } from "@/components/icon-action"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldRow, FormSection } from "@/components/form"
import { VerbMenu, type Verb } from "@/components/verbs"
import { useConfirm } from "@/components/confirm-dialog"
import { MonoValue } from "@/components/wire/mono-value"

/** A jail's own page. */
export const jailHref = (name: string) => `/security/intrusion/jails/${encodeURIComponent(name)}`

/** The service a jail watches, on a tile: its logo, a key for sshd, a bar for the rest. */
export function JailMark({ name, className }: { name: string; className?: string }) {
  return (
    <ProductLogo
      id={jailProduct(name)}
      fallback={name === "sshd" ? SecureConnection : Slash}
      className={className}
    />
  )
}

/**
 * Releasing every address a jail holds. Not destructive on the server by
 * design: whoever earned a ban earns the next one within minutes. It asks
 * first all the same, naming how many go: one press in a menu let a
 * campaign's thousands back in. Render `dialog` beside the menu.
 */
export function useJailRelease(onChanged: () => void, held: (jail: string) => number) {
  const [busy, setBusy] = useState(false)
  const { confirm, dialog } = useConfirm(undefined, held)
  const releaseAll = (jail: string) =>
    confirm((held) => {
      const count = held(jail)
      return {
        title: `Release all in ${jail}`,
        confirmLabel: "Release all",
        description: (
          <p>
            {count === 1 ? "1 address" : `${count.toLocaleString()} addresses`} may connect again
            until they earn a ban.
          </p>
        ),
        action: async () => {
          setBusy(true)
          try {
            const res = await post<{ unbanned: number }>(
              `/fail2ban/${encodeURIComponent(jail)}/unban-all`,
              {},
            )
            const released = res?.unbanned ?? count
            notify.success(
              released === 1
                ? `Released 1 ban in ${jail}`
                : `Released ${released.toLocaleString()} bans in ${jail}`,
            )
          } finally {
            // Released in batches: one that failed after others went through
            // still released those, so the list is read again either way.
            onChanged()
            setBusy(false)
          }
        },
      }
    })
  return { busy, releaseAll, dialog }
}

/** Watches, Failing and Total as columns of their own only where the table has the width. */
const OWN_COLUMN = "hidden @4xl/jails:table-cell"
const SECOND_LINE = "@4xl/jails:hidden"
/** On a phone the policy goes under the name: as a column it cut the jail's name to a letter. */
const POLICY_COLUMN = "hidden @lg/jails:table-cell"
const POLICY_LINE = "@lg/jails:hidden"
/**
 * At large text a phone has no room for the count and the menu beside the name:
 * the jail takes the row's width, and they stand under it, the count with its
 * column's word.
 */
const LARGE_TABLE =
  "@max-3xs/jails:block @max-3xs/jails:[&_tbody]:block @max-3xs/jails:[&_thead]:sr-only"
const LARGE_ROW =
  "@max-3xs/jails:grid @max-3xs/jails:grid-cols-main-end @max-3xs/jails:items-center @max-3xs/jails:px-5 @max-3xs/jails:py-2.5 @max-3xs/jails:[&>td]:p-0"
const LARGE_JAIL =
  "@max-3xs/jails:col-span-full @max-3xs/jails:max-w-full @max-3xs/jails:[&_.truncate]:wrap-anywhere @max-3xs/jails:[&_.truncate]:whitespace-normal"

/**
 * The jails, as a table read down its columns (D7): the jail, what it reads
 * (its files, or the journal and the match), who is failing inside its
 * window now, who it holds now, its bans since fail2ban started, and its
 * policy in words. The name opens the jail's page; `⋯` holds Tune and Release
 * all.
 *
 * It was a card per jail with an arrow at its end and its counts as figures
 * in fixed boxes; a table lines the counts up without the boxes, and a file
 * the host does not keep is said in the column that names it.
 */
export function JailsTable({
  jails,
  canManage,
  clientIp,
  onChanged,
}: {
  jails: Fail2banJail[]
  canManage: boolean
  /** The address this browser arrived from, offered to the allowlist by name. */
  clientIp?: string
  onChanged: () => void
}) {
  const [tuning, setTuning] = useState<string | null>(null)
  const { busy, releaseAll, dialog } = useJailRelease(
    onChanged,
    (name) => jails.find((jail) => jail.name === name)?.currentlyBanned ?? 0,
  )

  return (
    <Section title="Jails" count={jails.length}>
      {jails.length === 0 ? (
        <EmptyNote>No jail is enabled, so fail2ban bans nobody. Enable the sshd jail.</EmptyNote>
      ) : (
        <div className="@container/jails min-w-0">
          <Panel framed>
            <Table aria-label="Jails" className={LARGE_TABLE}>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Jail</TableHead>
                  <TableHead className={OWN_COLUMN}>Watches</TableHead>
                  <TableHead className={cn("text-right", OWN_COLUMN)}>Failing</TableHead>
                  <TableHead className={cn("text-right", !canManage && "@max-lg/jails:pr-5")}>
                    Banned
                  </TableHead>
                  <TableHead className={cn("text-right", OWN_COLUMN)}>Total</TableHead>
                  <TableHead className={cn(POLICY_COLUMN, !canManage && "pr-5")}>Policy</TableHead>
                  {canManage && (
                    <TableHead className="pr-5">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {jails.map((jail) => (
                  <JailRow
                    key={jail.name}
                    jail={jail}
                    verbs={
                      canManage
                        ? [
                            {
                              key: "tune",
                              label: "Tune",
                              icon: SettingsSliders,
                              run: () => setTuning(jail.name),
                            },
                            {
                              key: "release",
                              label: "Release all",
                              icon: LockOpen,
                              disabled: busy || jail.currentlyBanned === 0,
                              run: () => releaseAll(jail.name),
                            },
                          ]
                        : undefined
                    }
                  />
                ))}
              </TableBody>
            </Table>
          </Panel>
        </div>
      )}

      {dialog}
      {tuning && (
        <JailTuning
          jail={tuning}
          clientIp={clientIp}
          open
          onOpenChange={(o) => !o && setTuning(null)}
          onSaved={onChanged}
        />
      )}
    </Section>
  )
}

function JailRow({ jail, verbs }: { jail: Fail2banJail; verbs?: Verb[] }) {
  const watch = watchWords(jail)
  const blind = readsNothing(jail)
  const policy = policyWords(jail)
  const watches = (
    <span
      className={cn(
        "block truncate font-id text-hint",
        blind || jail.error ? "text-warning" : "text-muted-foreground",
      )}
      title={watch.text}
    >
      {jail.error
        ? "not answering"
        : blind
          ? `${jail.missing!.join(", ")} missing`
          : watch.journal
            ? `journal ${watch.text}`
            : watch.text}
    </span>
  )
  return (
    <TableRow data-slot="jail-row" data-jail={jail.name} className={LARGE_ROW}>
      <TableCell
        className={cn(
          "w-full max-w-0 py-2.5 pl-5 @lg/jails:w-[40%] @4xl/jails:w-[22%]",
          LARGE_JAIL,
        )}
      >
        <span className="flex h-[1lh] min-w-0 items-center gap-2.5 overflow-hidden @max-3xs/jails:h-auto">
          <JailMark
            name={jail.name}
            className="size-5 rounded-check [&_img]:size-3.5 [&>svg]:size-3"
          />
          <Link
            href={jailHref(jail.name)}
            className="truncate rounded-sm font-id font-medium focus-ring hover:underline"
          >
            {jail.name}
          </Link>
        </span>
        <span className={SECOND_LINE}>{watches}</span>
        <span
          className={cn("block truncate text-hint text-muted-foreground", POLICY_LINE)}
          title={policy}
        >
          {policy ?? "—"}
        </span>
      </TableCell>
      <TableCell className={cn("max-w-0 py-2.5 @4xl/jails:w-[30%]", OWN_COLUMN)}>
        {watches}
      </TableCell>
      <TableCell
        className={cn("numeric py-2.5 text-right", OWN_COLUMN, figureInk(jail.currentlyFailed))}
      >
        {jail.currentlyFailed.toLocaleString()}
      </TableCell>
      <TableCell
        className={cn(
          "numeric py-2.5 text-right @max-3xs/jails:text-left @max-3xs/jails:after:content-['_banned']",
          !verbs && "@max-lg/jails:pr-5",
          jail.currentlyBanned > 0 ? "text-warning" : "text-muted-foreground",
        )}
      >
        {jail.currentlyBanned.toLocaleString()}
      </TableCell>
      <TableCell
        className={cn("numeric py-2.5 text-right", OWN_COLUMN, figureInk(jail.totalBanned))}
      >
        {jail.totalBanned.toLocaleString()}
      </TableCell>
      <TableCell
        className={cn(
          "w-full max-w-0 py-2.5 text-muted-foreground",
          POLICY_COLUMN,
          !verbs && "pr-5",
        )}
      >
        <span className="block truncate" title={policy}>
          {policy ?? "—"}
        </span>
      </TableCell>
      {verbs && (
        <TableCell className="py-2 pr-5 text-right">
          <VerbMenu verbs={verbs} label={`Actions for ${jail.name}`} />
        </TableCell>
      )}
    </TableRow>
  )
}

/** A count goes quiet at zero: a column of grey noughts is not a signal. */
const figureInk = (value: number) => (value === 0 ? "text-muted-foreground" : undefined)

/** A policy value's key as the reader knows it. */
const VALUE_NAMES: Record<string, string> = {
  maxretry: "Failures",
  findtime: "Window",
  bantime: "Ban",
}

/** A policy value in words: seconds as a span, a count as itself. */
function valueWords(key: string, raw: string): string {
  const n = Number(raw)
  if (!Number.isFinite(n)) return raw
  if (key === "maxretry") return n.toLocaleString()
  return spanWords(n) ?? raw
}

// When a definition has its own line, put the explanation beneath
// the live value so it cannot squeeze the value out.
const JAIL_DETAILS =
  "px-5 py-2 @max-3xs/details:[&>dd]:flex-col @max-3xs/details:[&>dd]:items-start @max-3xs/details:[&>dd]:gap-1 @max-3xs/details:[&>dd>span:first-child]:whitespace-normal"

/**
 * A jail's policy as definitions: the rule in a sentence, then each number
 * in words with what a restart would change beside it (a value the running
 * server holds that the dashboard's drop-in does not is the one a restart
 * puts back), and the addresses it never bans.
 */
export function JailPolicyList({ policy }: { policy: PollState<JailPolicy> }) {
  const { data, error, loading } = policy
  if (loading && !data) return <LoadingRows rows={4} hold />
  if ((error && !data) || data?.error || (data && !Array.isArray(data.values)))
    return <EmptyNote>{data?.error ?? "The policy could not be read."}</EmptyNote>
  if (!data) return null
  return (
    <Panel framed>
      <DetailList ruled stackOnNarrow labelWidth="fixed" className={JAIL_DETAILS} size="body">
        <Detail label="Rule">{data.rule}</Detail>
        {data.values.map((value) => (
          <Detail
            key={value.key}
            label={VALUE_NAMES[value.key] ?? value.key}
            after={
              value.dropIn ? (
                <span
                  className={cn(
                    "text-hint",
                    value.drift ? "text-warning" : "text-muted-foreground",
                  )}
                >
                  {value.drift
                    ? `a restart loads ${valueWords(value.key, value.dropIn)}`
                    : "kept in the drop-in"}
                </span>
              ) : undefined
            }
          >
            <span className="numeric">{valueWords(value.key, value.running)}</span>
          </Detail>
        ))}
        <Detail label="Never banned" mono>
          {data.ignoreIp.length > 0 ? data.ignoreIp.join(", ") : "nothing"}
          {data.ignoreSelf && (
            <span className="font-sans text-muted-foreground"> and this host</span>
          )}
        </Detail>
      </DetailList>
    </Panel>
  )
}

/**
 * What the jail does with what it reads: the log or journal match it reads,
 * each action with whether it blocks anything, and for sshd whether the ban
 * lands on every port sshd listens on.
 */
export function JailActionsList({ policy }: { policy: PollState<JailPolicy> }) {
  const { data, loading } = policy
  if (loading && !data) return <LoadingRows rows={3} hold />
  if (!data || !Array.isArray(data.actions)) return null
  return (
    <Panel framed>
      <DetailList ruled stackOnNarrow labelWidth="fixed" className={JAIL_DETAILS} size="body">
        <Detail label="Reads" mono className="wrap-anywhere">
          {data.watches.kind === "files"
            ? (data.watches.files ?? []).join(", ")
            : data.watches.kind === "journal"
              ? `journal ${data.watches.match ?? ""}`
              : "nothing"}
        </Detail>
        {data.actions.map((action) => (
          <Detail
            key={action.name}
            // The label column is the Policy list's, so the two line up where
            // they stand one above the other (below `2xl`); an action's name
            // longer than it wraps (iptables-multiport at its hyphen) rather
            // than losing the part that tells actions apart.
            label={<MonoValue value={action.name} className="block" />}
          >
            {/* The verdict is never cut: where the words do not fit beside it
              they take a line of their own under it. */}
            <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
              <Status
                className="flex"
                verdict={action.enforces ? "ok" : "warning"}
                label={action.enforces ? action.kind : "blocks nothing"}
              />
              <span className="min-w-0 text-hint text-muted-foreground">{action.words}</span>
            </span>
          </Detail>
        ))}
        {data.coverage && (
          <Detail label="sshd ports">
            <span className="flex flex-wrap gap-2">
              {data.coverage.listening.map((port) => (
                <Tag
                  key={port}
                  mono
                  tone={data.coverage!.uncovered.includes(port) ? "danger" : undefined}
                >
                  {port} {data.coverage!.uncovered.includes(port) ? "not covered" : "covered"}
                </Tag>
              ))}
            </span>
          </Detail>
        )}
      </DetailList>
    </Panel>
  )
}

// The write bounds are netsec.jailParams. An untouched value can be outside
// them, e.g. a permanent ban (-1). Only validate what we would send.
const JAIL_FIELDS = [
  { key: "maxRetry", label: "Failures", hint: "before a ban", min: 1, max: 100 },
  { key: "findTime", label: "Window", hint: "seconds", min: 30, max: 604800 },
  { key: "banTime", label: "Ban for", hint: "seconds", min: 60, max: 31536000 },
] as const

/**
 * One jail's policy: the three numbers that decide whether it is doing
 * anything.
 *
 * A dashboard that can only unban one address at a time is a viewer with a
 * button. How many failures, in what window, for how long is the whole policy,
 * and it lives in a file whose layout differs by distribution.
 * fail2ban-client can set them on the running server, which is both easier to
 * get right and honest about what is in force now; the same values are then
 * written to a drop-in under jail.d so they survive a restart.
 */
export function JailTuning({
  jail,
  clientIp,
  open,
  onOpenChange,
  onSaved,
}: {
  jail: string
  clientIp?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const { data, error, refresh } = usePoll<JailConfig>(
    (signal) => get(`/fail2ban/${encodeURIComponent(jail)}/config`, undefined, signal),
    0,
    [jail],
    { enabled: open },
  )
  const [pending, setPending] = useState<Record<string, string>>({})
  const [ignore, setIgnore] = useState("")
  const addressInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  const failed = error ?? (data?.error ? new Error(data.error) : undefined)
  const fields = JAIL_FIELDS.map(({ key, label, hint, min, max }) => {
    const current = String(data?.[key] ?? "")
    const value = pending[key] ?? current
    const changed = value !== current
    const invalid = changed && (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
    const error = invalid ? `Enter a whole number from ${min} to ${max}.` : undefined
    return { key, label, hint, value, changed, error }
  })
  const changes = fields.filter((field) => field.changed)
  const canSave = data && !failed && changes.length > 0 && !changes.some((field) => field.error)

  const save = async () => {
    if (!canSave || busy) return
    setBusy(true)
    try {
      // One request for all changed numbers keeps the policy together.
      const params = Object.fromEntries(
        changes.map(({ key, value }) => [key.toLowerCase(), Number(value)]),
      )
      const res = await post<JailParamResult>(`/fail2ban/${encodeURIComponent(jail)}/config`, {
        params,
      })
      if (res.warning) {
        notify.warning(`${jail} partly updated`, { description: res.warning })
      } else {
        notify.success(`${jail} updated`, {
          description: res.persisted
            ? `Applied now and written to ${res.file}, so it survives a restart.`
            : undefined,
        })
      }
      setPending({})
      refresh()
      onSaved()
    } catch (err) {
      notify.error("Could not update the jail", err)
    } finally {
      setBusy(false)
    }
  }

  const allowlist = async (ip: string) => {
    try {
      await post(`/fail2ban/${encodeURIComponent(jail)}/ignore`, { ip, add: true })
      setIgnore("")
      refresh()
    } catch (err) {
      notify.error("Could not allowlist", err)
    }
  }

  const clientListed = Boolean(clientIp && data?.ignoreIp.includes(clientIp))

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      size="md"
      title={<>Tune {jail}</>}
      description="This many failures inside this window earns a ban of this length."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={save} pending={busy} disabled={busy || !canSave}>
            Apply
          </Button>
        </>
      }
    >
      {failed ? (
        <ErrorState error={failed} what={`${jail} settings`} onRetry={refresh} />
      ) : !data ? (
        <LoadingRows rows={4} hold />
      ) : (
        <div className="grid min-w-0 gap-7">
          <div className="flex items-center gap-3">
            <ProductLogo
              id={jailProduct(jail)}
              fallback={jail === "sshd" ? SecureConnection : Slash}
            />
            <div className="min-w-0 wrap-anywhere">
              <span className="text-title font-semibold">{jail}</span>
              <p className="text-hint text-muted-foreground">fail2ban jail</p>
            </div>
          </div>
          <FormSection title="Ban policy">
            <FieldRow columns={3}>
              {fields.map(({ key, label, value, hint, error }) => (
                <Field key={key} label={label} hint={hint} error={error}>
                  <Input
                    value={value}
                    inputMode="numeric"
                    aria-label={label}
                    disabled={busy}
                    onChange={(event) => {
                      const value = event.target.value
                      setPending((draft) => ({ ...draft, [key]: value }))
                    }}
                  />
                </Field>
              ))}
            </FieldRow>
          </FormSection>

          <FormSection title="Never ban">
            <div className="flex items-center justify-between gap-2">
              {/* The address this browser arrived from, by name. Banning
                yourself is the commonest way to lose a server you were in the
                middle of hardening, and the allowlist is the control that
                stops it — so the one address it most needs is one press. */}
              {clientIp && !clientListed && (
                <Button size="xs" variant="outline" onClick={() => allowlist(clientIp)}>
                  <Shield className="size-3" />
                  Never ban my address
                </Button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {data?.ignoreIp.map((ip) => (
                <Tag key={ip} mono className="max-w-full whitespace-normal">
                  <span className="min-w-0 wrap-anywhere">
                    {ip}
                    {ip === clientIp && <span className="text-faint"> (you)</span>}
                  </span>
                  <IconAction
                    type="button"
                    size="icon-xs"
                    label={`Stop allowlisting ${ip}`}
                    tooltip="Stop allowlisting"
                    className="text-muted-foreground hover:text-destructive pointer-coarse:size-11"
                    onClick={async (event) => {
                      const trigger = event.currentTarget
                      const byKeyboard = event.detail === 0
                      try {
                        await post(`/fail2ban/${encodeURIComponent(jail)}/ignore`, {
                          ip,
                          add: false,
                        })
                        // The refresh removes this button. Keep keyboard focus here
                        // unless the user moved on while the request was in flight.
                        if (byKeyboard && document.activeElement === trigger) {
                          addressInput.current?.focus()
                        }
                        refresh()
                      } catch (err) {
                        notify.error("Could not remove", err)
                      }
                    }}
                  >
                    <Cross />
                  </IconAction>
                </Tag>
              ))}
              {data?.ignoreIp.length === 0 && (
                <EmptyNote className="py-2">Nothing allowlisted.</EmptyNote>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Input
                ref={addressInput}
                value={ignore}
                onChange={(e) => setIgnore(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && ignore && allowlist(ignore)}
                placeholder="203.0.113.9 or 10.0.0.0/8"
                aria-label="Address or range to never ban"
                className="font-id text-xs"
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => allowlist(ignore)}
                disabled={!ignore}
              >
                Add
              </Button>
            </div>
          </FormSection>

          <Notice title="Applied now, and kept">
            The change goes to the running fail2ban at once and is written to a drop-in under{" "}
            <code className="font-id">/etc/fail2ban/jail.d</code>, which fail2ban reads last — so it
            survives a restart and the distribution&rsquo;s own jail.conf is left alone.
          </Notice>
        </div>
      )}
    </Modal>
  )
}
