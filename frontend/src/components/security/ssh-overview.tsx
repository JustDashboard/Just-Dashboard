"use client"

import { Explain } from "@/components/explain"
import type { LensReading } from "@/lib/log/lenses"
import type { LoginSession, SSHDConfig } from "@/lib/types"
import type { Finding } from "@/components/finding-list"

import { cn } from "@/lib/utils"
import { LoadingRows } from "@/components/loading"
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
 * figures; then how a login gets in, with who is signed in now beside it on
 * a wide screen; then the server's own keys and who holds a key, each across
 * the column. A block with nothing in it is not drawn.
 *
 * Until 13 Dec 2026 every block was a full-width table of the same 13px text
 * in this order: ways, the day's counts, keys, sessions, host keys. The
 * operator asked for "better hierarchy, more important stuff larger and more
 * up top": the counts are the figures the page is opened for, and the
 * sessions, one or two short rows, stand beside the ways from `2xl` rather
 * than stretch four columns over the whole sheet.
 */
export function SSHOverview({
  config,
  staged,
  readings,
  logUnread,
  pressed,
  sessions,
  sessionsRead,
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
  /** Who is signed in has answered once: until then the tables wait. */
  sessionsRead: boolean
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
  const beside = live.length > 0

  return (
    <div className="flex min-w-0 flex-col gap-8" data-slot="ssh-overview">
      <NeedsAttention findings={findings} />

      {/* A read that failed is a final state, not a load: the tiles it
          replaces stood for figures still coming, and there are none to
          hold room for, so what is under it moves up once. */}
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
            <Explain label="Where these are counted">
              From the auth log, read through its lens. Each opens the Log view on the lines it
              counts, and pressed again, on every line.
            </Explain>
          }
        />
      )}

      {/* Beside the ways from 2xl only: in a 7fr column narrower than that
          the ways lost their detail, the column the reader reads a state's
          reason in, from 1280 to about 1500px. The host's keys are not
          paired: a fingerprint is compared whole with a client's prompt, and
          in the 5fr column it was cut. */}
      {/* The tables wait for who is signed in, which decides whether the ways
          stand alone or beside the sessions; what is above them does not. */}
      {sessionsRead ? (
        <>
          <div
            className={cn(
              "grid min-w-0 items-start gap-8",
              beside && "2xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]",
            )}
          >
            <WaysTable ways={sshWays(config)} staged={staged} onChange={onSetting} />
            {beside && <SessionsTable sessions={live} />}
          </div>

          {hostKeys.length > 0 && <HostKeysTable keys={hostKeys} />}

          {keysBlock}
        </>
      ) : (
        <LoadingRows rows={6} label="Reading who is signed in" />
      )}
    </div>
  )
}
