"use client"

import { useId, useState } from "react"
import {
  Archive,
  Bell,
  Bug,
  Clock,
  FileText,
  Fingerprint,
  Gauge,
  Heart,
  LockClosed,
  Rocket,
  Slash,
  Terminal,
} from "@/components/icons"
import {
  neverSent,
  scopeName,
  sharedGroups,
  sharedItems,
  type SharedGroup,
  type SharedRecord,
} from "@/lib/account-link"
import { relativeTime, timestamp } from "@/lib/format"
import type { AccountLinkScope } from "@/lib/types"
import { MarkTile, type Mark } from "@/components/account-link/marks"
import { CopyAction } from "@/components/copy"
import { Detail, DetailList } from "@/components/detail-list"
import { Section } from "@/components/section"
import { platformProduct } from "@/components/product-logo"
import { Button } from "@/components/ui/button"

const ITEM_MARK: Record<string, Mark> = {
  version: { brand: true },
  os: { product: "linux" },
  uptime: { glyph: Clock, hue: "var(--tag-blue)" },
  access: { product: "tailscale" },
  metrics: { glyph: Gauge, hue: "var(--tag-cyan)" },
  counts: { product: "docker" },
  alerts: { glyph: Bell, hue: "var(--tag-pink)" },
  names: { product: "docker-compose" },
  packages: { product: "linux" },
  signins: { glyph: Fingerprint, hue: "var(--tag-slate)" },
  signIn: { glyph: Fingerprint, hue: "var(--tag-blue)" },
  ssh: { glyph: Terminal, hue: "var(--tag-violet)" },
  backupPeers: { glyph: Archive, hue: "var(--tag-blue)" },
  apps: { glyph: Rocket, hue: "var(--tag-violet)" },
  certificates: { glyph: LockClosed, hue: "var(--tag-green)" },
  scans: { glyph: Bug, hue: "var(--tag-amber)" },
  jobs: { glyph: Clock, hue: "var(--tag-violet)" },
  backupJobs: { glyph: Archive, hue: "var(--tag-violet)" },
  approvedScripts: { glyph: Terminal, hue: "var(--tag-violet)" },
  logDrain: { glyph: FileText, hue: "var(--tag-blue)" },
}

function groupMark(key: string, snapshot?: Record<string, unknown>): Mark {
  const section = (snapshot?.[key] ?? {}) as Record<string, unknown>
  switch (key) {
    case "server":
      return section.os
        ? { product: platformProduct(String(section.os).split(" ")[0]) ?? "linux" }
        : { brand: true }
    case "access":
      return section.kind === "tailscale"
        ? { product: "tailscale" }
        : { glyph: Terminal, hue: "var(--tag-slate)" }
    case "metrics":
      return ITEM_MARK.metrics
    case "containers":
      return { product: "docker" }
    case "stacks":
      return { product: "docker-compose" }
    case "backups":
      return { glyph: Archive, hue: "var(--tag-violet)" }
    case "deployments":
      return { glyph: Rocket, hue: "var(--tag-blue)" }
    case "alerts":
      return ITEM_MARK.alerts
    case "os":
      return ITEM_MARK.packages
    case "signIn":
    case "ssh":
    case "backupPeers":
    case "apps":
      return ITEM_MARK[key]
    case "signins":
      return ITEM_MARK.signins
    case "certificates":
      return ITEM_MARK.certificates
    case "imageScans":
      return ITEM_MARK.scans
    case "protocolVersions":
    case "capabilities":
    case "jobs":
      return ITEM_MARK.jobs
    case "backupJobs":
      return ITEM_MARK.backupJobs
    case "logDrain":
      return ITEM_MARK.logDrain
    case "approvedScripts":
      return ITEM_MARK.approvedScripts
    default:
      return { glyph: Heart, hue: "var(--tag-green)" }
  }
}

/**
 * What leaves this machine.
 *
 * Once linked it is the last heartbeat itself, read back as the groups it was sent in, rather than
 * a description of it: the page is the place a person checks that "observe" shared what it said
 * it would. Before there is a heartbeat — choosing a scope, waiting for approval, a link younger
 * than thirty seconds — the same question is answered for the scope in question, one thing to a
 * line with the mark of what it is read from, so the names Operate adds arrive as a line of their
 * own when it is picked.
 */
export function SharedFields({
  scope,
  peer = "site",
  snapshot,
  sentAt,
  className,
}: {
  scope: AccountLinkScope
  /** A hub is sent a few things the site never is (hub-link-protocol.md 5.4). */
  peer?: "site" | "hub"
  snapshot?: Record<string, unknown>
  sentAt?: string
  className?: string
}) {
  const groups = sharedGroups(snapshot)
  if (groups.length === 0) {
    return (
      <Section
        title="What this server will send"
        className={className}
        actions={<span className="text-xs text-muted-foreground">At {scopeName(scope)}</span>}
      >
        <ul className="grid min-w-0 gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
          {sharedItems(scope, peer).map((item) => (
            <li key={item.key} className="flex min-w-0 animate-rise items-center gap-3 text-body">
              <MarkTile mark={ITEM_MARK[item.key] ?? {}} />
              <span className="min-w-0">{item.label}</span>
            </li>
          ))}
        </ul>
        <Withheld peer={peer} />
      </Section>
    )
  }
  return (
    <Section
      title="What this server shares"
      className={className}
      actions={
        sentAt && (
          <span className="text-xs text-muted-foreground">Last sent {relativeTime(sentAt)}</span>
        )
      }
    >
      {/* Columns rather than a grid: the groups run from three rows to a dozen, and a grid row
          is as tall as its tallest, which left a screen of nothing beside the short ones. */}
      <div className="min-w-0 gap-x-12 md:columns-2 xl:columns-3">
        {groups.map((group) => (
          <Group key={group.key} group={group} mark={groupMark(group.key, snapshot)} />
        ))}
      </div>
      {peer === "hub" && (snapshot?.signIn != null || snapshot?.ssh != null) && (
        <div className="space-y-1 text-body text-muted-foreground">
          {snapshot?.signIn != null && <p>Only accounts that opt in share their sign-in grants.</p>}
          {snapshot?.ssh != null && (
            <p>
              Linux usernames and public key fingerprints are shared at Maintain with SSH key
              management enabled.
            </p>
          )}
        </div>
      )}
      <Withheld peer={peer} />
    </Section>
  )
}

/** A hub can receive deployment logs separately through a log drain. */
function Withheld({ peer }: { peer: "site" | "hub" }) {
  const heading = useId()
  return (
    <div className="min-w-0 space-y-3 border-t border-hairline pt-5">
      <p id={heading} className="eyebrow">
        {peer === "hub" ? "Never sent in the heartbeat" : "Never sent"}
      </p>
      <ul
        aria-labelledby={heading}
        className="grid min-w-0 gap-x-8 gap-y-2 text-body text-muted-foreground sm:grid-cols-3 xl:grid-cols-5"
      >
        {neverSent(peer).map((item) => (
          <li key={item} className="flex min-w-0 items-center gap-2">
            <Slash aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
            <span className="min-w-0 wrap-anywhere">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Group({ group, mark }: { group: SharedGroup; mark: Mark }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="mb-8 min-w-0 break-inside-avoid">
      <div className="flex min-w-0 items-center gap-2.5 pb-2.5">
        <MarkTile mark={mark} />
        <h3 id={heading} className="text-body font-semibold wrap-anywhere">
          {group.label}
        </h3>
      </div>
      <DetailList ruled stackOnNarrow labelWidth="fixed" size="body">
        {group.rows.map((row, i) => (
          <Detail key={`${row.label}-${i}`} label={row.label} className="wrap-anywhere">
            {group.key === "access" && row.copyLabel ? (
              <span className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 select-all">{row.value}</span>
                <CopyAction label={row.copyLabel} text={row.value} />
              </span>
            ) : row.time ? (
              timestamp(row.time)
            ) : (
              row.value
            )}
            {row.records && (
              <Records
                records={row.records}
                identities={group.key === "signIn" || group.key === "ssh"}
              />
            )}
          </Detail>
        ))}
      </DetailList>
    </section>
  )
}

/** How many records a list shows before "Show all": a group stays about as tall as its peers. */
const LISTED = 5

/**
 * A list the heartbeat carried, one record to a line led by its name. The rest of the line
 * truncates rather than wraps — an image digest had made every container three lines — and the
 * whole record is the line's title, so nothing that was sent is out of reach.
 */
function Records({ records, identities }: { records: SharedRecord[]; identities: boolean }) {
  const [all, setAll] = useState(false)
  const shown = all ? records : records.slice(0, LISTED)
  return (
    <div className="pt-1.5 pb-0.5">
      <ul className="grid grid-cols-start-main gap-x-3 gap-y-1">
        {shown.map((record, n) =>
          identities ? (
            // A phone has no hover to reveal which identities and keys left the server.
            <li key={n} className="col-span-2 min-w-0 [overflow-wrap:anywhere]">
              <span>{record.title}</span>
              <span className="block text-hint text-muted-foreground">{record.detail}</span>
              {record.fingerprints?.map((value, i) => (
                <code key={i} className="block text-hint">
                  {value}
                </code>
              ))}
            </li>
          ) : (
            <li
              key={n}
              title={[record.title, record.detail].filter(Boolean).join(" · ")}
              className="col-span-2 grid grid-cols-subgrid items-baseline"
            >
              <span className="max-w-44 truncate">{record.title}</span>
              <span className="min-w-0 truncate text-hint text-muted-foreground">
                {record.detail}
              </span>
            </li>
          ),
        )}
      </ul>
      {records.length > LISTED && (
        <Button
          size="xs"
          variant="ghost"
          className="mt-1 -ml-2 text-muted-foreground"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show all ${records.length}`}
        </Button>
      )}
    </div>
  )
}
