"use client"

import { StaleNotice } from "@/components/stale"
import { useLayoutEffect, useRef, useState } from "react"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { get, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import { readNativeProfile, type NativeProfile } from "@/lib/network/native-profile"
import type { DNSView } from "@/lib/types"
import { useConfirm } from "@/components/confirm-dialog"
import { Field, OptionRow } from "@/components/form"
import { Detail, DetailList } from "@/components/detail-list"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { NetworkDevice } from "@/components/icons"
import { ProductLogo, interfaceProduct } from "@/components/product-logo"
import { useDraftClose } from "../use-draft-close"
import { SidePanel } from "@/components/side-panel"
import { EmptyNote, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

import { encryptionOf } from "@/components/network/dns/resolvers"
import {
  rebaseSplitDNS,
  splitDNSEffect,
  splitDNSIntent,
  type SplitDNSDraft,
  type SplitDNSEdit,
} from "@/components/network/dns/split-dns"

type Link = DNSView["resolved"]["links"][number]

/**
 * Each link resolved holds DNS settings for: its servers, its search and
 * routing domains, whether names nothing claims may go to it, and its own
 * DNS over TLS and DNSSEC. The global upstreams are this page's drop-in; a
 * link's are its network manager's, so split DNS for a link — "names under
 * corp.example go to the VPN's server" — is written through the link's native
 * profile, with the same temporary apply and reconnection confirmation as
 * every other native profile change.
 *
 * A link is a card of one height whatever it carries: its name over its
 * servers and domains, its transport, its DNSSEC setting and its route in
 * columns that line up down the list. For an administrator the card opens the
 * link's split DNS; for anyone else it is a reading, with no arrow.
 */
export function LinkScopes({
  view,
  rows,
  onChanged,
}: {
  /** Undefined while the first read is out. */
  view?: DNSView
  /** How many links the list held last time, for the height it waits at. */
  rows: number
  onChanged: () => void
}) {
  const { can } = useAuth()
  const [open, setOpen] = useState<string>()
  if (!view) return rows > 0 ? <ChoiceListSkeleton rows={rows} /> : null
  const links = view.resolved.links
  return (
    <>
      {links.length === 0 ? (
        <EmptyNote>
          {view.resolved.active
            ? "No link carries DNS servers or domains of its own."
            : "systemd-resolved is not running, so no link has a DNS scope."}
        </EmptyNote>
      ) : (
        <ChoiceList>
          {links.map((link) => (
            <LinkRow
              key={link.name}
              link={link}
              onSplit={can("system.admin") ? () => setOpen(link.name) : undefined}
            />
          ))}
        </ChoiceList>
      )}
      {open && (
        <SplitDNSEditor
          key={open}
          device={open}
          onCancel={() => setOpen(undefined)}
          onApplied={() => {
            setOpen(undefined)
            onChanged()
          }}
        />
      )}
    </>
  )
}

function LinkRow({ link, onSplit }: { link: Link; onSplit?: () => void }) {
  const routing = link.domains.filter((d) => d.startsWith("~"))
  const search = link.domains.filter((d) => !d.startsWith("~"))
  const encryption = encryptionOf(link.dnsOverTLS)
  const route = link.defaultRoute ? "Default route" : "Routed names only"
  return (
    <ChoiceRow
      leading={<ProductLogo id={interfaceProduct(link.name)} size="sm" fallback={NetworkDevice} />}
      title={<span className="align-top font-mono">{link.name}</span>}
      verb={`Edit split DNS for ${link.name}`}
      description={
        <span className="align-top font-mono">
          {[
            link.servers.length > 0 ? link.servers.join(" ") : "no servers",
            routing.length > 0 && `routes ${routing.join(" ")}`,
            search.length > 0 && `search ${search.join(" ")}`,
          ]
            .filter(Boolean)
            .join(" · ")}
          {/* On a phone the readings at the card's edge give way to its name. */}
          <span className="align-top font-sans sm:hidden"> · {route.toLowerCase()}</span>
        </span>
      }
      disabled={!onSplit}
      onSelect={onSplit}
      trailing={
        <>
          <span className="w-28 max-lg:hidden">
            <Tag>{encryption === "plain" ? "classic DNS" : `DoT ${link.dnsOverTLS}`}</Tag>
          </span>
          <span className="w-32 max-lg:hidden">
            <Tag>DNSSEC {link.dnssec || "default"}</Tag>
          </span>
          <span className="w-36 max-sm:hidden">
            <Status tone={link.defaultRoute ? "running" : "notice"} label={route} />
          </span>
        </>
      }
    />
  )
}

const fieldNames: Record<keyof SplitDNSDraft, string> = {
  servers: "DNS servers",
  routing: "Routing domains",
  search: "Search domains",
  exclusive: "Use only these servers on this link",
}

function SplitDNSEditor({
  device,
  onApplied,
  onCancel,
}: {
  device: string
  onApplied: () => void
  onCancel: () => void
}) {
  const { can } = useAuth()
  const writable = can("system.admin") && can("destructive")
  const profile = usePoll<NativeProfile>(
    async (signal) =>
      readNativeProfile(
        await get(`/network/native/profiles/${encodeURIComponent(device)}`, undefined, signal),
        device,
      ),
    30_000,
    [device],
  )
  const view = profile.data
  const [draft, setDraft] = useState<SplitDNSEdit>()
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string>()
  const { confirm, dialog } = useConfirm()
  // Keep the accepted baseline even if a poll withdraws editing altogether.
  const updated =
    view?.editable && view.intent && view.generation && view.generation !== draft?.generation
      ? rebaseSplitDNS(view.intent, view.generation, draft)
      : undefined
  if (!draft && updated) setDraft(updated)
  const { dismiss, dialog: discard } = useDraftClose({
    name: `split DNS on ${device}`,
    dirty: Boolean(
      draft &&
      (Object.keys(fieldNames) as (keyof SplitDNSDraft)[]).some(
        (key) => draft[key] !== draft.initial[key],
      ),
    ),
    busy: applying,
    guardNavigation: true,
    close: onCancel,
  })
  const prepared =
    view?.intent && draft && !updated && !draft.conflicts.length
      ? splitDNSIntent(view.intent, draft)
      : undefined
  const blocked =
    applying || !writable || !view?.editable || Boolean(profile.error) || !prepared?.intent
  // An open confirmation survives polls; its callback checks the review it
  // was opened for is still the one rendered.
  const latest = useRef({ blocked, draft })
  useLayoutEffect(() => {
    latest.current = { blocked, draft }
  })
  const edit = (patch: Partial<SplitDNSDraft>, resolved?: keyof SplitDNSDraft) => {
    if (!draft) return
    const next = { ...draft, ...patch }
    next.conflicts = draft.conflicts.filter(
      (key) => key !== resolved && next[key] !== draft.initial[key],
    )
    setDraft(next)
    setError(undefined)
  }
  const apply = () => {
    if (!draft || blocked || !prepared?.intent || !view) return
    const intent = prepared.intent
    void confirm({
      title: `Apply split DNS to ${device}`,
      description: `The existing ${view.owner} profile ${view.profile ?? ""} restarts this connection with the new DNS servers and domains. Reconnect and confirm within 90 seconds to keep them; otherwise the independent host watchdog restores the previous profile.`,
      confirmLabel: "Apply temporary settings",
      action: async () => {
        if (latest.current.blocked || latest.current.draft !== draft)
          throw new Error("The native profile changed. Review the retained draft before applying.")
        setApplying(true)
        try {
          await put(`/network/native/profiles/${encodeURIComponent(device)}`, {
            generation: draft.generation,
            intent,
          })
        } catch (err) {
          setApplying(false)
          setError(err instanceof Error ? err.message : String(err))
          profile.refresh()
          throw err
        }
        notify.success(`Split DNS applied to ${device}; confirm the reconnection to keep it`)
        onApplied()
        return "reported"
      },
    })
  }
  return (
    <SidePanel
      open
      onOpenChange={(next) => !next && dismiss()}
      title={`Split DNS for ${device}`}
      description="The link's DNS servers and domains in its native persistent profile."
      size="lg"
      initialFocus="body"
      footer={
        draft && view?.editable ? (
          <>
            <Button variant="outline" onClick={dismiss}>
              Cancel
            </Button>
            <Button
              onClick={apply}
              disabled={blocked}
              className="h-auto min-h-(--control-h) max-w-full whitespace-normal"
            >
              Apply temporary split DNS
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={dismiss}>
            Close
          </Button>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-6">
        <StaleNotice
          error={profile.error}
          refresh={profile.refresh}
          lastSuccess={profile.lastSuccess}
          reading="native profile"
        />
        {!view && !profile.error && (
          <p className="text-body text-muted-foreground">Reading the link&rsquo;s native owner…</p>
        )}
        {view && (
          <DetailList>
            <Detail label="Profile">{view.profile ?? "No supported persistent owner"}</Detail>
            <Detail label="Manager">
              {view.owner}
              {view.version && ` · ${view.version}`}
            </Detail>
            <Detail label="Runtime">
              {view.runtime.status} · {view.runtime.reason ?? "Not verified"}
            </Detail>
          </DetailList>
        )}
        {view && !view.editable && (
          <Notice title="This link's DNS is not edited here" tone="warning">
            {view.refusal ??
              "Its native owner is not one the dashboard edits, so its DNS is changed there."}
          </Notice>
        )}
        {draft && view?.editable && (
          <div className="flex min-w-0 flex-col gap-5">
            <Field
              label={fieldNames.servers}
              htmlFor="split-dns-servers"
              hint="IP literals, one per line; IPv4 and IPv6 go to their own family."
              error={prepared?.error?.includes("server") ? prepared.error : undefined}
            >
              <Textarea
                id="split-dns-servers"
                className="font-mono"
                rows={2}
                value={draft.servers}
                onChange={(event) => edit({ servers: event.target.value })}
              />
            </Field>
            <Field
              label={fieldNames.routing}
              htmlFor="split-dns-routing"
              hint="Names under these go only to this link. Write . to make it the route for every name."
              error={
                prepared?.error && !prepared.error.includes("server") ? prepared.error : undefined
              }
            >
              <Textarea
                id="split-dns-routing"
                className="font-mono"
                rows={2}
                value={draft.routing}
                onChange={(event) => edit({ routing: event.target.value })}
              />
            </Field>
            <Field
              label={fieldNames.search}
              htmlFor="split-dns-search"
              hint="Tried after single-label names; names under them also route to this link."
            >
              <Textarea
                id="split-dns-search"
                className="font-mono"
                rows={2}
                value={draft.search}
                onChange={(event) => edit({ search: event.target.value })}
              />
            </Field>
            <OptionRow
              title={fieldNames.exclusive}
              hint="Ignores the DNS servers DHCP or router advertisements hand out for it."
              checked={draft.exclusive}
              onCheckedChange={(checked) => edit({ exclusive: checked })}
            />
            <ul aria-label="What resolved will do" className="flex flex-col gap-1">
              {splitDNSEffect(draft, device).map((line) => (
                <li key={line} className="text-body text-muted-foreground">
                  {line}
                </li>
              ))}
            </ul>
            {updated ? (
              <Notice title="The native profile changed" tone="warning">
                Use the latest values for fields you left alone. You can review any conflicting
                changes before applying.
                <Button
                  size="xs"
                  variant="outline"
                  className="ml-2"
                  disabled={Boolean(profile.error)}
                  onClick={() => {
                    setDraft(updated)
                    setError(undefined)
                  }}
                >
                  Use the latest profile
                </Button>
              </Notice>
            ) : (
              draft.conflicts.map((key) => (
                <Notice
                  key={key}
                  role="group"
                  aria-label={`${fieldNames[key]} conflict`}
                  title={`${fieldNames[key]} changed on the server`}
                  tone="warning"
                >
                  The latest profile has{" "}
                  <code className="whitespace-pre-wrap">
                    {String(draft.initial[key]) || "no entries"}
                  </code>
                  . Keeping your draft replaces this value when you apply.
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => edit({}, key)}>
                      Keep my draft
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => edit({ [key]: draft.initial[key] }, key)}
                    >
                      Use current value
                    </Button>
                  </div>
                </Notice>
              ))
            )}
            {error && (
              <p role="alert" className="text-body text-destructive">
                {error}
              </p>
            )}
            <p className="text-hint text-muted-foreground">
              Only DNS servers and domains change; addresses, methods and routes stay the
              profile&rsquo;s own.
            </p>
          </div>
        )}
        {dialog}
        {discard}
      </div>
    </SidePanel>
  )
}
