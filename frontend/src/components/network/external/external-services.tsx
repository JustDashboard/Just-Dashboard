"use client"

import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { ExternalCheck, ExternalVantage } from "@/lib/network/external"
import { WireHost } from "@/components/wire/wire"
import { Bone } from "@/components/bone"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { NoReading, ReadingLine, ReadingLines } from "@/components/reading-line"
import {
  approvedServices,
  checkOutcome,
  checkTarget,
  checkTime,
  familyWord,
  newestFirst,
  type CheckOutcome,
} from "@/components/network/external/reading"

/**
 * This server's approved services, each with the last check that asked about
 * it: its ports and families, and what that check measured. The sources are
 * listed further down with when each last polled, and every check is in the
 * table; what a service alone says is whether the outside reached it.
 *
 * A wiring picture of the sources, the internet and the services stood here
 * until 0.9.22 (#721). While the sources load one line waits, the shape the
 * section most often has.
 */
export function ExternalServices({
  vantages,
  checks,
  loading,
}: {
  vantages: ExternalVantage[]
  checks: ExternalCheck[]
  loading?: boolean
}) {
  const sorted = newestFirst(checks)
  const services = approvedServices(vantages.filter((v) => !v.revokedAt))
  return (
    <Panel plain aria-label="Approved services">
      <PanelHeader title="Approved services" count={loading ? undefined : services.length} />
      <PanelBody>
        {!loading && services.length === 0 ? (
          <p className="text-hint text-muted-foreground">
            No source is approved to check a service yet: enroll one with the names, addresses and
            ports it may measure.
          </p>
        ) : (
          <ReadingLines reflow>
            {loading ? (
              <ReadingLine
                mark={<WireHost size="sm" />}
                name="This server"
                hint={<Bone className="w-32" />}
              >
                <NoReading>
                  <Bone className="w-40" />
                </NoReading>
              </ReadingLine>
            ) : (
              services.map((service) => {
                const last = sorted.find((check) => checkTarget(check, vantages) === service.target)
                return (
                  <ReadingLine
                    key={service.target}
                    mark={<WireHost size="sm" />}
                    name={<span className="font-mono normal-case">{service.target}</span>}
                    hint={
                      <span className="font-mono">
                        {service.ports.map((port) => `:${port}`).join(" ")} ·{" "}
                        {service.families.map(familyWord).join(" ")}
                      </span>
                    }
                  >
                    <OutcomeWords
                      outcome={checkOutcome(last)}
                      at={last ? checkTime(last) : undefined}
                    />
                  </ReadingLine>
                )
              })
            )}
          </ReadingLines>
        )}
      </PanelBody>
    </Panel>
  )
}

/** A line's outcome and when it was said, coloured only where it was measured. */
export function OutcomeWords({ outcome, at }: { outcome: CheckOutcome; at?: string }) {
  return (
    <span
      className={cn(
        outcome.kind === "reached" && "text-success",
        outcome.kind === "failed" && "text-destructive",
        outcome.kind === "unclear" && "text-warning",
      )}
    >
      {outcome.word}
      {at && <span className="font-normal text-muted-foreground"> · {relativeTime(at)}</span>}
    </span>
  )
}
