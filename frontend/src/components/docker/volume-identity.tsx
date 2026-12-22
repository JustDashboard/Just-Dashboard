"use client"

import Link from "next/link"
import { Database } from "@/components/icons"
import { bytes, relativeTime, timestamp } from "@/lib/format"
import type { VolumeDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { emptyMountpointWhy, KEPT_ELSEWHERE, whyTitle } from "@/components/backups/shared"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { StatusDot } from "@/components/status-dot"
import {
  STANDING_COLOR,
  STANDING_LABEL,
  holderHue,
  holderOf,
  isAnonymous,
  shortName,
  sizeReading,
  splitName,
  standing,
  standingWords,
  volumeProduct,
  type Backup,
} from "@/components/docker/volumes"

/**
 * The line a volume's page opens on (`IdentityHeader`, laid out as a
 * project's header): the volume as the product whose data it holds, its name
 * with a Compose project's prefix a step back, where it stands beside it, and
 * after it only the facts that are not the expected answer (as #696 cut the
 * container's): how much is in it, where it is kept when that is not this
 * server's disk, the stack whose it is, and whether a backup covers it. When
 * it was made and its path are under Configuration and in ⋯.
 */
export function VolumeIdentity({
  volume,
  productOf,
  backup,
  stacks,
  command,
  menu,
}: {
  volume: VolumeDetail
  productOf: Map<string, string>
  /** What the Backups page says covers it; undefined while read or unreadable. */
  backup?: Backup
  /** The stacks this dashboard can open, so a stack named here is a link only when it exists. */
  stacks: Set<string>
  /** The one brand-faced command, from `IdentityVerbs`. */
  command?: React.ReactNode
  /** Every other verb, behind ⋯. */
  menu?: React.ReactNode
}) {
  const { prefix, rest } = splitName(volume)
  const warning = backup && ["none", "paused", "configured"].includes(backup.state)
  const size = sizeReading(volume)
  const holder = holderOf(volume)
  return (
    <IdentityHeader
      label={`About ${volume.name}`}
      // The views strip under it draws the rule, so the line draws none of its own.
      className="animate-rise border-b-0 pb-0"
      mark={volumeProduct(volume, productOf)}
      fallback={Database}
      title={
        <span
          className={cn("truncate font-mono", isAnonymous(volume) && "text-muted-foreground")}
          title={volume.name}
        >
          {/* A hash nobody chose is its first twelve characters, as its row
              has it; Configuration and Copy name have all of it. */}
          {isAnonymous(volume) ? (
            `${shortName(volume)}…`
          ) : (
            <>
              {prefix && <span className="text-muted-foreground">{prefix}</span>}
              {rest}
            </>
          )}
        </span>
      }
      state={<VolumeState volume={volume} />}
      command={command}
      menu={menu}
      facts={
        <>
          {warning && backupFact(backup)}
          <Fact className="numeric font-medium text-foreground">
            {size.bytes !== undefined ? bytes(size.bytes) : size.word}
          </Fact>
          {(volume.driver !== "local" || volume.mountType) && (
            <Fact>
              {volume.driver === "local" ? (
                <span className="font-mono">{volume.mountType} mount</span>
              ) : (
                <>
                  kept by <span className="font-mono">{volume.driver}</span>
                </>
              )}
            </Fact>
          )}
          {holder.kind === "stack" && (
            <Fact>
              {stacks.has(holder.name) ? (
                <Link
                  href={`/docker/stacks/${encodeURIComponent(holder.name)}`}
                  className="rounded-sm font-medium focus-ring hover:underline"
                  style={{ color: holderHue(holder) }}
                >
                  {holder.name}
                </Link>
              ) : (
                <span className="font-medium" style={{ color: holderHue(holder) }}>
                  {holder.name}
                </span>
              )}
            </Fact>
          )}
          {backup && !warning && backupFact(backup)}
        </>
      }
    />
  )
}

/**
 * Where it stands, beside its name: in use, held by stopped containers, or
 * what a prune would do to it. A volume whose containers could not be listed
 * says that, and nothing about a prune it cannot be sure of.
 */
function VolumeState({ volume }: { volume: VolumeDetail }) {
  if (volume.usersUnread) {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
        title="The containers could not be listed, so who mounts it is not known."
      >
        <StatusDot tone="unknown" />
        mounts not read
      </span>
    )
  }
  const s = standing(volume)
  const words = standingWords(volume)
  return (
    <span
      role="status"
      aria-label={`Volume state: ${words.word}`}
      title={STANDING_LABEL[s]}
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium",
        words.warning && "text-warning",
      )}
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: STANDING_COLOR[s] }}
      />
      {words.word}
    </span>
  )
}

/**
 * Whether a backup covers it, in the words the Backups page would use. A
 * function rather than a component: the line dots each child that is not a
 * `Fact` itself, and a component wrapping one was dotted twice. A volume
 * whose files no folder here holds says it is not backed up here (nothing to
 * back up, for memory), the reason on hover, where Back up… would have been.
 */
function backupFact(backup: Backup) {
  if (backup.state === "elsewhere") {
    const kept = KEPT_ELSEWHERE[backup.kept ?? "mount"]
    return (
      <Fact title={whyTitle(kept.why, emptyMountpointWhy(backup.emptyBy))} data-backup="elsewhere">
        {kept.word}
      </Fact>
    )
  }
  return (
    <Fact
      title={
        backup.state === "none"
          ? emptyMountpointWhy(backup.emptyBy)
          : backup.jobs.map((job) => job.jobName).join(", ") || undefined
      }
      className={cn(
        backup.state === "protected" && "text-success",
        backup.state !== "protected" && "text-warning",
      )}
    >
      {backup.state === "protected" ? (
        backup.lastAt ? (
          <span title={timestamp(backup.lastAt)}>backed up {relativeTime(backup.lastAt)}</span>
        ) : (
          "backup never ran"
        )
      ) : backup.state === "configured" || backup.state === "paused" ? (
        (backup.word ?? "backup paused")
      ) : (
        "not backed up"
      )}
    </Fact>
  )
}

/** The line at its loaded height while the volume is read: a tile, a name and a run of facts. */
export function VolumeIdentityWaiting() {
  return <IdentityHeader className="border-b-0 pb-0" loading state command fallback={Database} />
}
