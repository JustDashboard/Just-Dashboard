"use client"

import { useRef, useState } from "react"
import { post, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import {
  egressDraftProblems,
  egressRequestFromDraft,
  type EgressDraft,
  type EgressGroup,
  type EgressStep,
} from "@/lib/network/egress"
import type { NetworkLink } from "@/lib/types"
import { FlowActions, FlowPanelHeader, FlowSteps } from "@/components/flow"
import { Modal } from "@/components/modal"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { useDraftClose } from "../use-draft-close"
import { EgressFields } from "./egress-fields"
import { EgressReview } from "./egress-review"

const STEPS = [
  { key: "members", label: "Members", question: "Which paths can carry traffic?" },
  { key: "traffic", label: "Traffic", question: "Which traffic uses these paths?" },
  { key: "probes", label: "Probes", question: "How should each path be measured?" },
  { key: "recovery", label: "Recovery", question: "When should traffic switch paths?" },
  { key: "review", label: "Review", question: "Review the group" },
] as const

/** Back, changes made from review and refused requests all keep one draft. */
export function EgressGroupForm({
  open,
  onOpenChange,
  initial,
  editing,
  links,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initial: EgressDraft
  editing?: EgressGroup
  links: NetworkLink[]
  /** A page addressed by name follows a rename. */
  onSaved: (name: string) => void
}) {
  const [draft, setDraft] = useState<EgressDraft>(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [step, setStep] = useState<EgressStep | "review">("members")
  const [fromReview, setFromReview] = useState(false)
  const [reviewed, setReviewed] = useState(Boolean(editing))
  const [tried, setTried] = useState(false)
  const top = useRef<HTMLDivElement>(null)
  const index = STEPS.findIndex((s) => s.key === step)
  const problems = egressDraftProblems(draft)
  const { dismiss, dialog } = useDraftClose({
    name: draft.name.trim() || "this egress group",
    dirty: JSON.stringify(initial) !== JSON.stringify(draft),
    busy,
    close: () => onOpenChange(false),
  })

  const move = (next: EgressStep | "review", field?: string, origin?: "review-edit") => {
    setFromReview(origin === "review-edit" || Boolean(field && fromReview))
    setStep(next)
    setTried(Boolean(field))
    setError(undefined)
    if (next === "review") setReviewed(true)
    requestAnimationFrame(() => {
      if (!top.current) return
      const target = field ? document.getElementById(field) : top.current
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: field ? "center" : "start" })
    })
  }
  const submit = async () => {
    if (busy) return
    const issue =
      problems.find((p) => p.step === step) ??
      (reviewed || step === "recovery" ? problems[0] : undefined)
    if (issue) return move(issue.step, issue.field)
    if (step !== "review") return move(reviewed ? "review" : STEPS[index + 1].key)
    setBusy(true)
    setError(undefined)
    try {
      const body = egressRequestFromDraft(draft)
      if (editing) await put(`/network/egress/${editing.id}`, body)
      else await post("/network/egress", body)
      notify.success(editing ? `${draft.name} saved` : `${draft.name} created`, {
        description: editing
          ? "A changed configuration needs a new simulation before automation."
          : "Its members are measured from now; it carries no traffic until you enable it.",
      })
      onOpenChange(false)
      onSaved(draft.name.trim())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      top.current?.focus()
      top.current?.scrollIntoView({ block: "start" })
    } finally {
      setBusy(false)
    }
  }
  const devices = links.filter((l) => l.role !== "container" && l.name !== "lo")
  const previous = index > 0 ? () => !busy && move(STEPS[index - 1].key) : undefined
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && dismiss()}
      onBack={fromReview ? () => !busy && move("review") : previous}
      title={editing ? `Edit ${editing.name}` : "New egress group"}
      description="Candidate next hops for selected traffic, measured through their own paths"
      size="lg"
      footer={
        <FlowActions
          className="w-full border-0 p-0"
          secondary={
            <>
              <Button variant="ghost" onClick={dismiss} disabled={busy}>
                Cancel
              </Button>
              {index > 0 && (
                <Button
                  variant="outline"
                  className="phone-screen:hidden"
                  disabled={busy}
                  onClick={previous}
                >
                  Back
                </Button>
              )}
            </>
          }
        >
          <Button onClick={() => void submit()} disabled={busy} pending={busy}>
            {step === "review"
              ? editing
                ? "Save"
                : "Create group"
              : reviewed || step === "recovery"
                ? "Review"
                : "Continue"}
          </Button>
        </FlowActions>
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        <div
          tabIndex={-1}
          ref={top}
          role="group"
          aria-label={`Step ${index + 1} of ${STEPS.length}, ${STEPS[index].label}`}
          className="min-w-0 space-y-3 outline-none phone-screen:scroll-mt-3"
        >
          <FlowSteps steps={[...STEPS]} current={index} />
          <FlowPanelHeader title={STEPS[index].question} className="p-0" />
        </div>
        {error && (
          <div role="alert">
            <Notice tone="danger" title="Not saved">
              {error}
            </Notice>
          </div>
        )}
        {step === "review" ? (
          <EgressReview
            draft={draft}
            editing={Boolean(editing)}
            busy={busy}
            change={(next) => move(next, undefined, "review-edit")}
          />
        ) : (
          <EgressFields
            step={step}
            draft={draft}
            set={(patch) => setDraft((d) => ({ ...d, ...patch }))}
            problems={tried ? problems : []}
          />
        )}
        <datalist id="egress-devices">
          {devices.map((l) => (
            <option key={l.name} value={l.name} />
          ))}
        </datalist>
      </div>
      {dialog}
    </Modal>
  )
}
