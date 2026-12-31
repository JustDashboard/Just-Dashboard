"use client"

import { cn } from "@/lib/utils"
import { Detail, DetailList } from "@/components/detail-list"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { replicationPath } from "@/components/database/import/model"
import type { DbImportLive } from "@/components/database/import/types"
import { MonoValue } from "@/components/wire/mono-value"

const TONE = { default: "", warning: "text-warning", danger: "text-destructive" } as const

/**
 * One more fact on a line of them. It wraps whole, and its dot stays with what
 * it follows: a line on a phone broke between "2.4" and "MB behind", and began
 * with the dot.
 */
export function Piece({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <>
      {"\u00a0· "}
      <span className={cn("inline-block", className)}>{children}</span>
    </>
  )
}

/**
 * A replication in three rows: the source it is read from and how far behind
 * the target is, the subscription that follows it and whether it applies what
 * it receives, and the database it fills here with how many tables are in.
 *
 * Every row stands from the first moment of a replication, before there is a
 * subscription to read, so the step keeps its height when one appears.
 */
export function ReplicationFacts({ live }: { live: DbImportLive }) {
  const imp = live.import
  const path = replicationPath(live)
  return (
    <DetailList data-slot="replication-facts" aria-label={`How ${imp.database} follows its source`}>
      <Detail label="Source">
        <span className="font-id wrap-anywhere">
          {imp.source.address}
          {imp.source.database && ` · ${imp.source.database}`}
        </span>
        {path.subscribed && (
          <span className={TONE[path.lag.tone]}>
            <Piece>{path.lag.words}</Piece>
            {path.lag.note && <Piece>{path.lag.note}</Piece>}
          </span>
        )}
      </Detail>
      <Detail label="Subscription">
        <MonoValue value={imp.name} />
        {path.subscribed ? (
          <span title={path.errors.title}>
            <Piece className={cn(!path.applying && "text-warning")}>
              {path.applying ? "applying changes" : "not applying changes"}
            </Piece>
            {path.errors.words && (
              <Piece className={TONE[path.errors.tone]}>{path.errors.words}</Piece>
            )}
          </span>
        ) : (
          <>
            {" "}
            <TextShimmer>being made</TextShimmer>
          </>
        )}
      </Detail>
      <Detail label="This server">
        <MonoValue value={imp.database} />
        <Piece>{path.copied}</Piece>
      </Detail>
    </DetailList>
  )
}
