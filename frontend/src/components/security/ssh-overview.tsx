"use client"

import { Crosshair, Key, SignIn, UserMinus } from "@/components/icons"
import type { LensReading } from "@/lib/log/lenses"
import type { LoginSession, SSHDConfig } from "@/lib/types"
import { FindingList, type Finding } from "@/components/finding-list"
import { InfoTip } from "@/components/form"
import type { LensReadingsState } from "@/components/logs/lens-readings"
import { LensReadingLine, type ReadingLook } from "@/components/logs/lens-reading-line"
import { ReadingLines } from "@/components/reading-line"
import { Section } from "@/components/section"
import { sshFindings, sshWays } from "@/components/security/ssh-model"
import {
  HostKeysTable,
  KeysTable,
  SessionsTable,
  WaysTable,
} from "@/components/security/ssh-tables"

/** A hue per measure: a login is not a failure, and neither is drawn grey. */
const LOOKS: Record<string, ReadingLook> = {
  accepted: { icon: SignIn, hue: "var(--tag-green)" },
  failed: { icon: Key, hue: "var(--tag-amber)" },
  invalid: { icon: UserMinus, hue: "var(--tag-red)" },
  attackers: { icon: Crosshair, hue: "var(--tag-violet)" },
}

/**
 * The SSH page's reading view, on one column: what is wrong first, then how
 * a login gets in, what the last day made of it, who holds a key, who is
 * signed in now and the server's own keys. Each block stands on the same
 * left edge at the same width; a block with nothing in it is not drawn.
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

  return (
    <div className="flex min-w-0 flex-col gap-10" data-slot="ssh-overview">
      {findings.length > 0 && (
        <Section title="Findings" count={findings.length}>
          <FindingList findings={findings} emptyLabel="" emphasize />
        </Section>
      )}

      <WaysTable ways={sshWays(config)} staged={staged} onChange={onSetting} />

      <Section
        title="Last 24 hours"
        actions={
          logUnread ? undefined : (
            <InfoTip label="Where these are counted">
              From the auth log, read through its lens. Each line opens the Log view on the lines it
              counts.
            </InfoTip>
          )
        }
      >
        {logUnread ? (
          <p className="text-body text-muted-foreground" data-slot="ssh-log-unread">
            {logUnread}
          </p>
        ) : (
          // Two across, not four: each line keeps its trend's fixed width, and
          // four of those leave the figure a few pixels at any width.
          <ReadingLines>
            {readings.tiles.map((tile) => (
              <LensReadingLine
                key={tile.reading.id}
                tile={tile}
                window={readings.window}
                look={LOOKS[tile.reading.id] ?? LOOKS.attackers}
                pressed={pressed === tile.reading.id}
                onPick={() => onPress(tile.reading)}
              />
            ))}
          </ReadingLines>
        )}
      </Section>

      {(config.keyedAccounts.length > 0 || keys?.partial) && (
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
      )}

      {live.length > 0 && <SessionsTable sessions={live} />}

      {hostKeys.length > 0 && <HostKeysTable keys={hostKeys} />}
    </div>
  )
}
