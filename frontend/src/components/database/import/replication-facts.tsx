"use client"

import { cn } from "@/lib/utils"
import { Detail, DetailList } from "@/components/detail-list"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { replicationPath } from "@/components/database/import/model"
import type { DbImportLive } from "@/components/database/import/types"

const TONE = { default: "", warning: "text-warning", danger: "text-destructive" } as const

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
        <span className="font-mono wrap-anywhere">
          {imp.source.address}
          {imp.source.database && ` · ${imp.source.database}`}
        </span>
        {path.subscribed && (
          <span className={TONE[path.lag.tone]}>
            {" "}
            · {path.lag.words}
            {path.lag.note && ` · ${path.lag.note}`}
          </span>
        )}
      </Detail>
      <Detail label="Subscription">
        <span className="font-mono wrap-anywhere">{imp.name}</span>{" "}
        {path.subscribed ? (
          <span title={path.errors.title}>
            ·{" "}
            <span className={cn(!path.applying && "text-warning")}>
              {path.applying ? "applying changes" : "not applying changes"}
            </span>
            {path.errors.words && (
              <span className={TONE[path.errors.tone]}> · {path.errors.words}</span>
            )}
          </span>
        ) : (
          <TextShimmer>being made</TextShimmer>
        )}
      </Detail>
      <Detail label="This server">
        <span className="font-mono wrap-anywhere">{imp.database}</span> · {path.copied}
      </Detail>
    </DetailList>
  )
}
