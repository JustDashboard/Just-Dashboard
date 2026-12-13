"use client"

import type { LensReading } from "@/lib/log/lenses"
import type { LoginSession, SSHDConfig } from "@/lib/types"
import type { Finding } from "@/components/finding-list"
import { InfoTip } from "@/components/form"
import { cn } from "@/lib/utils"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import { Section } from "@/components/section"
import { NeedsAttention } from "@/components/security/attention"
import { DayCounts } from "@/components/security/day-counts"
import { sshFindings, sshWays } from "@/components/security/ssh-model"
import {
  HostKeysTable,
  KeysTable,
  SessionsTable,
  WaysTable,
} from "@/components/security/ssh-tables"

/** Each count's own hue (§10): the figure and its trend are drawn in it. */
const HUES: Record<string, string> = {
  accepted: "var(--tag-green)",
  failed: "var(--tag-amber)",
  invalid: "var(--tag-red)",
  attackers: "var(--tag-violet)",
}

/**
 * The SSH page's reading view, on the page's one column: what is wrong
 * first, then what the last day made of the ways in, as the page's headline
 * figures; then how a login gets in beside who is signed in now and the
 * server's own keys, and who holds a key across the column under them. A
 * block with nothing in it is not drawn.
 *
 * Until 13 Dec 2026 every block was a full-width table of the same 13px text
 * in this order: ways, the day's counts, keys, sessions, host keys. The
 * operator asked for "better hierarchy, more important stuff larger and more
 * up top": the counts are the figures the page is opened for, and the short
 * tables stand two across from `xl` rather than each stretching four columns
 * over the whole sheet.
 */
export function SSHOverview({
  config,
  staged,
  readings,
  logUnread,
  pressed,
  sessions,
  onSetting,
  onPress,
}: {
  config: SSHDConfig
  /** The directives the draft changes. */
  staged: ReadonlySet<string>
  readings: LensReadingsState
  /** Why the auth log cannot be read, when it cannot. */
  logUnread?: string
  /** The reading the Log view was last narrowed to. */
  pressed?: string
  sessions?: LoginSession[]
  onSetting: (key: string) => void
  onPress: (reading: LensReading) => void
}) {
  const findings: Finding[] = sshFindings(config).map((found) => ({
    id: found.id,
    level: found.level,
    title: found.title,
    // The title is the whole of it: no second sentence to open.
    detail: found.title,
    meta: found.at ? <span className="truncate font-mono">{found.at}</span> : undefined,
    action: found.setting
      ? { label: "Change", onClick: () => onSetting(found.setting!) }
      : found.href
        ? { label: found.verb ?? "Open", href: found.href }
        : undefined,
  }))
  const keys = config.keySources
  const hostKeys = config.hostKeys ?? []
  const live = (sessions ?? []).filter((session) => session.isSsh)

  const keysBlock = (config.keyedAccounts.length > 0 || keys?.partial) && (
    <div className="flex min-w-0 flex-col gap-2">
      {config.keyedAccounts.length > 0 && <KeysTable config={config} />}
      {keys?.partial ? (
        <p className="text-hint text-muted-foreground" data-slot="ssh-keys-partial">
          Keys also come from <span className="font-mono text-foreground">{keys.command}</span>,
          which this list cannot see.
        </p>
      ) : (keys?.unreadable ?? 0) > 0 ? (
        <p className="text-hint text-muted-foreground" data-slot="ssh-keys-unreadable">
          {keys!.unreadable === 1
            ? "One home directory could not be read."
            : `${keys!.unreadable} home directories could not be read.`}
        </p>
      ) : null}
    </div>
  )
  const beside = live.length > 0 || hostKeys.length > 0

  return (
    <div className="flex min-w-0 flex-col gap-8" data-slot="ssh-overview">
      <NeedsAttention findings={findings} />

      {logUnread ? (
        <Section title="Last 24 hours">
          <p className="text-body text-muted-foreground" data-slot="ssh-log-unread">
            {logUnread}
          </p>
        </Section>
      ) : (
        <DayCounts
          readings={readings}
          hues={HUES}
          pressed={pressed}
          onPick={onPress}
          actions={
            <InfoTip label="Where these are counted">
              From the auth log, read through its lens. Each opens the Log view on the lines it
              counts.
            </InfoTip>
          }
        />
      )}

      {/* Two across from xl: the ways are five short rows, and who is in and
          the host's keys are one or two each; a column apiece kept every one
          of them a strip of four cells across the whole sheet. */}
      <div
        className={cn(
          "grid min-w-0 items-start gap-8",
          beside && "xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]",
        )}
      >
        <WaysTable ways={sshWays(config)} staged={staged} onChange={onSetting} />
        {beside && (
          <div className="flex min-w-0 flex-col gap-8">
            {live.length > 0 && <SessionsTable sessions={live} paired />}
            {hostKeys.length > 0 && <HostKeysTable keys={hostKeys} paired />}
          </div>
        )}
      </div>

      {keysBlock}
    </div>
  )
}
