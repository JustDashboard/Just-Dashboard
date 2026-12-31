"use client"

import { useEffect, useState } from "react"
import { get } from "@/lib/api"
import type {
  AccessBoundary,
  BoundaryAfterVerify,
  BoundaryImpact,
  BoundaryProposal,
} from "@/lib/types"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { Bone } from "@/components/bone"
import { BOUNDARY_STATE, boundaryQuery, judgeable } from "@/components/security/boundary"
import { RowList } from "@/components/row-list"
import { Section } from "@/components/section"
import { Notice } from "@/components/state"
import { Stale } from "@/components/stale"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { useRetryFocus } from "@/components/security/retry-focus"

/**
 * What a proposed change does to the way the dashboard is reached, asked of
 * the server while the form is still being filled in. The answer arrives a
 * moment after typing stops, so a half-typed address is not judged.
 */
export function useBoundaryCheck(proposal: BoundaryProposal | undefined) {
  const key = proposal ? JSON.stringify(boundaryQuery(proposal)) : ""
  const [settled, setSettled] = useState(key)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(key), 300)
    return () => clearTimeout(timer)
  }, [key])
  const complete = judgeable(proposal)
  const ready = complete && settled === key
  const check = usePoll<{ impacts: BoundaryImpact[] }>(
    (signal) =>
      get("/security/boundary/check", JSON.parse(settled) as Record<string, string>, signal),
    0,
    [settled],
    { enabled: ready && settled !== "" },
  )
  return {
    impacts: ready ? check.data?.impacts : undefined,
    // Until the answer for exactly this proposal is in, the form waits; a
    // check that failed leaves the decision to the server's own gate.
    checking: complete && !check.error && (!ready || check.loading || check.data === undefined),
  }
}

/**
 * The impacts, worst first: a cut is the server's refusal before it is made,
 * an effect is what confirming acknowledges.
 */
export function BoundaryImpacts({ impacts }: { impacts: BoundaryImpact[] | undefined }) {
  if (!impacts || impacts.length === 0) return null
  const cuts = impacts.filter((impact) => impact.level === "cuts")
  const affects = impacts.filter((impact) => impact.level === "affects")
  return (
    <div className="flex flex-col gap-2" aria-label="Access boundary">
      {cuts.length > 0 && (
        <Notice tone="danger" title="This would cut your way in">
          <ul className="list-disc pl-5">
            {cuts.map((impact) => (
              <li key={impact.text}>{impact.text}</li>
            ))}
          </ul>
        </Notice>
      )}
      {affects.length > 0 && (
        <Notice tone="warning" title="This crosses the dashboard's access boundary">
          <ul className="list-disc pl-5">
            {affects.map((impact) => (
              <li key={impact.text}>{impact.text}</li>
            ))}
          </ul>
          <p className="mt-1">Going ahead acknowledges it.</p>
        </Notice>
      )}
    </div>
  )
}

/**
 * The access boundary, each part with whether it holds: Caddy as the only
 * routable listener, the allowlist that runs before sign-in, the tailnet,
 * SSH for a tunnel, and previews that stay on the tailnet. The five things
 * every change on these pages is judged against.
 *
 * A group of rows read across: the check, the server's evidence, its state,
 * on the same ground as the protection table over it. A broken one is also a
 * finding at the top of the page, with the button that mends it; here it is
 * the record. While the read is out the five rows stand as bones at their
 * height; a read that failed is one line with Retry.
 */
export function BoundaryPanel({
  boundary,
  closed = false,
}: {
  boundary: PollState<AccessBoundary>
  /** The server refused this reader the read (a 403): who may read it is said, with no Retry. */
  closed?: boolean
}) {
  // The page reads the boundary once for this section and its findings.
  const { data, error, refresh } = boundary
  const held = data?.checks.filter((check) => check.state === "held").length
  // Answered, Retry goes away: the focus goes to the checks it brought.
  const pressed = useRetryFocus(
    () => data !== undefined,
    () => document.querySelector<HTMLElement>('[data-section="access-boundary"] ul'),
  )
  return (
    // Rows lay out by the panel's width (the column beside an open sidebar is
    // a phone's), so the evidence is never cut to a word.
    <div data-section="access-boundary" className="@container/boundary min-w-0">
      <Section
        title="Access boundary"
        count={data ? `${held} of ${data.checks.length} held` : undefined}
        actions={<Stale error={data ? error : undefined} />}
        grouped
      >
        {closed && !data ? (
          <p className="flex items-center gap-3 px-5 py-3.5 text-body">
            <Status tone="unknown" label="administrators only" />
          </p>
        ) : error && !data ? (
          <p className="flex items-center gap-3 px-5 py-3.5 text-body">
            <Status tone="warning" label="unreadable" />
            <Button
              size="xs"
              variant="outline"
              aria-label="Retry Access boundary"
              onClick={() => {
                pressed("boundary")
                refresh()
              }}
            >
              Retry
            </Button>
          </p>
        ) : (
          <RowList
            aria-label="Access boundary"
            tabIndex={-1}
            className="rounded-group focus-ring-inset"
          >
            {(data?.checks ?? BOUNDARY_WAITING).map((check) => (
              <li
                key={check.id}
                data-check={check.id}
                data-state={data ? check.state : undefined}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 px-5 py-2.5 @3xl/boundary:grid-cols-[minmax(0,20rem)_minmax(0,1fr)_7rem]"
              >
                <span className="min-w-0 text-body font-medium text-foreground">
                  {data ? check.title : <Bone className="w-52" />}
                </span>
                <span className="col-span-2 col-start-1 row-start-2 min-w-0 text-hint wrap-anywhere text-muted-foreground @3xl/boundary:col-span-1 @3xl/boundary:col-start-2 @3xl/boundary:row-start-1">
                  {data ? check.detail : <Bone className="w-64 max-w-full" />}
                </span>
                <span className="col-start-2 row-start-1 justify-self-end @3xl/boundary:col-start-3">
                  {data ? (
                    <Status
                      className="flex"
                      verdict={BOUNDARY_STATE[check.state].verdict}
                      label={BOUNDARY_STATE[check.state].label}
                    />
                  ) : (
                    <Bone className="w-12 text-xs" />
                  )}
                </span>
              </li>
            ))}
          </RowList>
        )}
      </Section>
    </div>
  )
}

/** The five checks the backend always answers with, as the rows wait for them. */
const BOUNDARY_WAITING = (["ingress", "allowlist", "tailnet", "ssh", "previews"] as const).map(
  (id) => ({ id, title: "", detail: "", state: "unknown" as const }),
)

/**
 * The boundary after a pending change, beside how it stood before. A
 * boundary that held and no longer does is the one thing to read before
 * keeping the change.
 */
export function BoundaryChanges({ boundary }: { boundary: BoundaryAfterVerify }) {
  return (
    <div className="mt-2 space-y-1" aria-label="Access boundary after this change">
      {!boundary.before && (
        <p>
          The dashboard has no picture of the boundary from before this change, so only how it
          stands now is shown.
        </p>
      )}
      <ul className="space-y-1">
        {(boundary.before ? boundary.changes : boundary.checks.map(asChange)).map((change) => (
          <li key={change.id} className="flex flex-wrap items-baseline gap-x-2">
            <Status
              verdict={change.lost ? "critical" : BOUNDARY_STATE[change.after].verdict}
              label={change.lost ? "lost" : BOUNDARY_STATE[change.after].label}
            />
            <span className="font-medium">{change.title}</span>
            {(change.lost || change.after !== "held") && (
              <span className="text-muted-foreground">{change.detail}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function asChange(check: BoundaryAfterVerify["checks"][number]) {
  return {
    id: check.id,
    title: check.title,
    before: check.state,
    after: check.state,
    detail: check.detail,
    lost: false,
  }
}
