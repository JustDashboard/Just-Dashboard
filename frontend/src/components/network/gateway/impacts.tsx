"use client"

import { useEffect, useMemo, useState } from "react"
import { post } from "@/lib/api"
import type { EntryFlow, GatewayImpact, GatewayPreview } from "@/lib/types"
import { Disclosure } from "@/components/form"
import { ErrorState } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  flowWord,
  gatewayReview,
  impactTone,
  layerTone,
  type ForwardRequest,
  type NATRequest,
  type PreviewAnswer,
} from "@/components/network/gateway/reading"

/**
 * What saving a forward or a NAT entry would do, asked of the server while the
 * form is edited: the same validation and host checks a save runs, with no
 * lock, journal or host change, and the consequences a save does not refuse —
 * an overlapping entry whose rule would win, a local service losing its port,
 * the limits and lists that also judge the traffic, the connections left on an
 * old translation, and the host's other chains as modeled for this flow.
 */
export function useGatewayPreview(
  draft?:
    | { kind: "forward"; id: number; forward: ForwardRequest }
    | { kind: "nat"; id: number; nat: NATRequest },
) {
  const [answer, setAnswer] = useState<PreviewAnswer>()
  const [attempt, setAttempt] = useState(0)
  // Give each edit its own identity immediately, before the debounce starts.
  const body = draft && JSON.stringify(draft)
  const request = useMemo(() => (body ? { body, attempt } : undefined), [body, attempt])
  // A save refusal (including the switch for forwarding) belongs to that review alone.
  const [refusal, setRefusal] = useState<{ request: typeof request; error: unknown }>()
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      post<GatewayPreview>("/network/gateway/preview", JSON.parse(request.body), {
        signal: controller.signal,
      })
        .then((preview) => {
          if (!controller.signal.aborted) setAnswer({ request, preview })
        })
        .catch((err) => {
          if (!controller.signal.aborted)
            setAnswer({ request, error: err instanceof Error ? err : new Error(String(err)) })
        })
    }, 400)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [request])
  return {
    ...gatewayReview(request, answer),
    retry: () => setAttempt((n) => n + 1),
    saveError: refusal?.request === request ? refusal?.error : undefined,
    setSaveError: (error: unknown) => setRefusal({ request, error }),
  }
}

const SEVERITY_WORD: Record<GatewayImpact["severity"], string> = {
  refused: "refused",
  warning: "check",
  info: "note",
}

/** The preview, as the section at the foot of the editor. */
export function ImpactList({
  preview,
  pending,
  error,
  canSave,
  retry,
}: ReturnType<typeof useGatewayPreview>) {
  if (error) return <ErrorState what="the gateway preview" error={error} onRetry={retry} />
  if (!preview) {
    return pending ? (
      <p className="text-hint text-muted-foreground" aria-live="polite">
        Checking what saving would do…
      </p>
    ) : null
  }
  const nothing =
    preview.impacts.length === 0 && !preview.connections?.tracked && preview.flows.length === 0
  return (
    <section aria-label="What saving does" className="min-w-0 space-y-3 pt-2">
      <p className="flex flex-wrap items-center gap-2 text-body font-medium">
        What saving does
        {!canSave && (
          <Button type="button" size="xs" variant="outline" onClick={retry}>
            Check again
          </Button>
        )}
      </p>
      {nothing && (
        <p className="text-hint text-muted-foreground">
          Nothing else on this server overlaps it or judges its traffic.
        </p>
      )}
      {preview.impacts.length > 0 && (
        <ul className="space-y-2">
          {preview.impacts.map((impact, index) => (
            <li key={index} className="flex min-w-0 items-baseline gap-2 text-hint">
              <Tag tone={impactTone(impact)} className="shrink-0">
                {SEVERITY_WORD[impact.severity]}
              </Tag>
              <span className="min-w-0 text-muted-foreground">{impact.message}</span>
            </li>
          ))}
        </ul>
      )}
      {preview.connections && preview.connections.error && (
        <p className="text-hint text-muted-foreground">{preview.connections.error}</p>
      )}
      {preview.flows.length > 0 && <FlowSummary flows={preview.flows} />}
    </section>
  )
}

/** Each modeled flow's verdict, with its layers folded under it; named where several entries share a list. */
export function FlowSummary({ flows, named = false }: { flows: EntryFlow[]; named?: boolean }) {
  return (
    <ul className="space-y-2" aria-label="Modeled policy layers">
      {flows.map((flow) => (
        <li key={flow.entry} className="min-w-0 text-hint">
          <Disclosure
            quiet
            summary={
              <span className="flex min-w-0 items-baseline gap-2 text-hint font-normal whitespace-normal">
                <Tag tone={layerTone(flow.verdict)} className="shrink-0">
                  {flow.verdict === "clear" ? "clear" : flow.verdict}
                </Tag>
                <span className="min-w-0 text-muted-foreground">
                  {named && <span className="text-foreground">{flow.name} · </span>}
                  {named
                    ? flow.direction === "inbound"
                      ? "arriving"
                      : "leaving"
                    : flow.direction === "inbound"
                      ? "Arriving"
                      : "Leaving"}
                  : {flowWord(flow)}
                </span>
              </span>
            }
          >
            <ul className="mt-1.5 space-y-1 pl-4">
              {flow.layers.map((layer, index) => (
                <li key={index} className="min-w-0 text-muted-foreground">
                  <span className="font-id text-foreground">
                    {layer.family} {layer.table} {layer.chain}
                  </span>{" "}
                  <span>
                    {layer.verdict}
                    {layer.rule ? ` at rule ${layer.rule}` : ""}
                    {layer.path ? ` (${layer.path})` : ""}
                  </span>
                  {" — "}
                  {layer.reason}
                </li>
              ))}
            </ul>
          </Disclosure>
        </li>
      ))}
    </ul>
  )
}
