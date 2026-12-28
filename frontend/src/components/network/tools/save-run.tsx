"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { PromptDialog } from "@/components/prompt-dialog"
import { Button } from "@/components/ui/button"
import type { PathRequest } from "@/lib/network/investigator-types"
import { post } from "@/lib/api"
import {
  diagnosticNameProblem,
  resultReading,
  type DiagnosticRequest,
  type DiagnosticResult,
  type DiagnosticRun,
} from "@/lib/network/diagnostics"
import { runHref } from "@/components/network/saved-runs"

/** Save an explicit new run from the draft. Opening the prompt emits no probe. */
export function SaveDiagnosticRun({
  request,
  label,
  disabled,
}: {
  request: DiagnosticRequest
  label: string
  disabled: boolean
}) {
  return <SaveRunSnapshot snapshot={{ kind: "probe", request }} label={label} disabled={disabled} />
}

type Snapshot =
  { kind: "probe"; request: DiagnosticRequest } | { kind: "investigation"; request: PathRequest }

function runScope(draft: Snapshot) {
  if (draft.kind === "investigation") {
    const { sourceKind, containerId, family, protocol, port, sourceAddress, mark, measure } =
      draft.request
    return [
      sourceKind === "container" ? `container ${containerId?.slice(0, 12)}` : "this host",
      family === "inet6" ? "IPv6" : "IPv4",
      protocol.toUpperCase(),
      port && `port ${port}`,
      sourceAddress && `source ${sourceAddress}`,
      mark && `mark ${mark}`,
      measure ? "bounded TCP measurement requested" : "evidence without connection measurement",
    ]
      .filter(Boolean)
      .join(" · ")
  }
  const { port, record, option, verify } = draft.request
  return [
    record,
    option,
    verify
      ? `verify ${verify} ${port ? `on TCP port ${port}` : "with ICMP"}`
      : port && `port ${port}`,
  ]
    .filter(Boolean)
    .join(" · ")
}

export function SaveRunSnapshot({
  snapshot,
  label,
  disabled,
}: {
  snapshot: Snapshot
  label: string
  disabled: boolean
}) {
  const [draft, setDraft] = useState<Snapshot>()
  const scope = draft && runScope(draft)
  const router = useRouter()
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        onClick={() =>
          setDraft(
            snapshot.kind === "probe"
              ? { kind: "probe", request: { ...snapshot.request } }
              : { kind: "investigation", request: { ...snapshot.request } },
          )
        }
      >
        Run and save
      </Button>
      {draft && (
        <PromptDialog
          open
          title="Save a diagnostic run"
          onOpenChange={(open) => !open && setDraft(undefined)}
          label="Run name"
          initial={`${label} · ${draft.request.target || "this host"}`}
          validate={diagnosticNameProblem}
          verb="Run and save"
          hint={
            <>
              <span className="mb-2 block text-body wrap-anywhere text-foreground">
                {label} · <span className="font-mono">{draft.request.target || "this host"}</span>
                {scope && ` · ${scope}`}
              </span>
              {draft.kind === "investigation"
                ? "Investigates the selected source and tuple with a 30-second operation deadline, retaining each layer’s evidence and unknowns."
                : "Starts one explicit test from this server with a 90-second deadline and retains its bounded result."}{" "}
              Leaving the page keeps it running. A backend restart interrupts it without rerunning
              it.
            </>
          }
          onSubmit={async (name) => {
            const saved = await post<DiagnosticRun>(
              draft.kind === "investigation"
                ? "/network/diagnostics/investigate"
                : "/network/diagnostics/",
              draft.kind === "investigation"
                ? { name, investigation: draft.request }
                : { name, request: draft.request },
            )
            router.push(runHref(saved.id))
          }}
        />
      )}
    </>
  )
}

/** A held result can expire. Saving its ID must never fall back to running a new test. */
export function SaveHeldResult({ result, label }: { result: DiagnosticResult; label: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const { resultId, target, summary, duration } = result
  if (!resultId) return null
  const verdict = resultReading(result, result.tool === "wol" ? "packet sent" : undefined)
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        Save this result
      </Button>
      <PromptDialog
        open={open}
        onOpenChange={setOpen}
        title="Save this result"
        label="Run name"
        initial={`${label} · ${target || "this host"}`}
        validate={diagnosticNameProblem}
        verb="Save result"
        hint={
          <>
            <span className="mb-2 block text-body wrap-anywhere text-foreground">
              {label} · <span className="font-mono">{target || "this host"}</span> · {verdict.label}
              {duration && ` · ${duration}`}
              {summary && <span className="mt-1 block text-hint">{summary}</span>}
            </span>
            Saves this result without running the tool again. Results are held for fifteen minutes
            after they arrive.
          </>
        }
        onSubmit={async (name) => {
          const saved = await post<DiagnosticRun>("/network/diagnostics/results", {
            resultId,
            name,
          })
          router.push(runHref(saved.id))
        }}
      />
    </>
  )
}
