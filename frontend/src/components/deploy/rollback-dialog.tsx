"use client"

import { useId, useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowDown, Globe, Pin } from "@/components/icons"
import { post } from "@/lib/api"
import { notify } from "@/lib/toast"
import { relativeTime } from "@/lib/format"
import { useAuth } from "@/hooks/use-auth"
import { FormFact, FormFacts } from "@/components/form"
import { Modal } from "@/components/modal"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { ChoiceCard } from "@/components/choice-card"
import { GroupRule } from "@/components/choice-row"
import { AuthorMark } from "@/components/git/marks"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import type { DeploymentEngineRun, DeploymentRelease } from "@/lib/types"
import { RunActorMark } from "@/components/deploy/run-marks"
import { ReleaseRevision } from "@/components/deploy/release-revision"
import { runCommit, runTitle, runTriggerLine } from "@/components/deploy/vocabulary"
import { DATA_COPY_HOURS, NOT_POINTED } from "@/components/deploy/data-rollback-model"

/**
 * Roll back the live release to a retained one.
 *
 * Two steps: choose (skipped when a specific release is already named — the
 * Deployments row's "Roll back to this release" opens straight into review),
 * then a review that says what moves and what does not. Ordinary
 * confirmation is this dialog itself — nothing is typed, because rolling back
 * replaces one immutable, already-built release with another rather than
 * destroying anything (spec §5.7). For the same reason the command wears the
 * brand face rather than the danger red: it is the one thing this dialog is
 * for, and it can be undone by rolling forward.
 *
 * Choosing is picking one of a run of releases, so each is a card with the
 * lit edge (§16), led by the face or product of whoever deployed it. The
 * review shows the live release over its replacement. Operations observes
 * the current routes only. The retained release has its own frozen settings.
 *
 * The database is never rolled back with the release. What the review can
 * add, off unless ticked, is a side copy of each linked database as it was
 * when the chosen release went live (`data-copies.tsx`), restored once the
 * rollback has finished and linked from its run page — a copy to compare with
 * or restore from, which production is never pointed at.
 */
export function RollbackDialog({
  open,
  onOpenChange,
  projectId,
  target,
  environmentId,
  liveRelease,
  releases,
  runs,
  domains,
  remote,
  initialReleaseId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: number
  target: string
  environmentId: number
  liveRelease?: DeploymentRelease
  releases: DeploymentRelease[]
  runs: DeploymentEngineRun[]
  /** Undefined without current route evidence. An empty list confirms no public domains. */
  domains: string[] | undefined
  /** The project's source remote, so a push is drawn as the forge it came from. */
  remote?: string
  /** Preselects a release and opens straight into the review step. */
  initialReleaseId?: number
}) {
  const router = useRouter()
  const { can } = useAuth()
  const copyId = useId()
  const eligible = releases.filter(
    (release) => release.state === "retained" && release.id !== liveRelease?.id,
  )
  const [step, setStep] = useState<"choose" | "review">(initialReleaseId ? "review" : "choose")
  const [selected, setSelected] = useState<number | undefined>(initialReleaseId ?? eligible[0]?.id)
  const [busy, setBusy] = useState(false)
  const [withCopy, setWithCopy] = useState(false)

  // Radix keeps this component mounted across a close/open cycle, so its
  // state needs resetting on the way in rather than relying on a remount —
  // the same reason `ConfirmDialog` keys itself on the request it is showing.
  // Adjusted during render (React's documented pattern for this) rather than
  // in an effect, which would set state after an extra, visible frame.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setStep(initialReleaseId ? "review" : "choose")
      setSelected(initialReleaseId ?? eligible[0]?.id)
      setWithCopy(false)
    }
  }

  const release = eligible.find((candidate) => candidate.id === selected)
  // Offered where the server says the release has a point to restore, and to
  // whoever may read a copy's credentials; ticked, it holds only for the
  // release it was ticked for.
  const canCopy = Boolean(release?.dataCopy?.eligible) && can("system.admin")
  const copying = canCopy && withCopy
  const runOf = (candidate?: DeploymentRelease) =>
    candidate && runs.find((entry) => entry.id === candidate.runId)

  const rollback = async () => {
    if (!release) return
    setBusy(true)
    try {
      const started = await post<DeploymentEngineRun>(
        `/deploy/${projectId}/environments/${environmentId}/rollback`,
        { releaseId: release.id },
      )
      if (copying) {
        // A second request, after the first is accepted: the copy waits for
        // this run and is restored once it ends. A refusal here leaves the
        // rollback running, and says so rather than undoing it.
        try {
          await post(
            `/deploy/${projectId}/environments/${environmentId}/releases/${release.id}/data-copies`,
            { afterRunId: started.id },
          )
        } catch (error) {
          notify.error("The rollback started, but the side copy could not be requested", error)
        }
      }
      router.push(`/deploy/${projectId}/runs/${started.id}`)
    } catch (error) {
      notify.error("Could not roll back", error)
      setBusy(false)
    }
  }

  const previous =
    step === "review" && !initialReleaseId ? () => !busy && setStep("choose") : undefined
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      onBack={previous}
      title={step === "review" && release ? `Roll back to release #${release.number}` : "Roll back"}
      description="Choose a retained release and review what moves before rolling back."
      footer={
        <>
          {previous && (
            <Button
              variant="outline"
              className="phone-screen:hidden"
              onClick={previous}
              disabled={busy}
            >
              Back
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          {step === "choose" ? (
            <Button disabled={!release} onClick={() => setStep("review")}>
              Continue
            </Button>
          ) : (
            <Button disabled={!release || busy} pending={busy} onClick={rollback}>
              Roll back
            </Button>
          )}
        </>
      }
    >
      {step === "choose" ? (
        <div className="space-y-4">
          {liveRelease && (
            <ReleaseLine
              release={liveRelease}
              run={runOf(liveRelease)}
              remote={remote}
              status={<Status tone="running" label="Live" />}
            />
          )}
          <GroupRule label="Retained" count={eligible.length} />
          {eligible.length === 0 ? (
            <p className="py-6 text-center text-body text-muted-foreground">
              No retained release is eligible for rollback.
            </p>
          ) : (
            <div role="group" aria-label="Retained releases" className="grid gap-2">
              {eligible.map((candidate) => {
                const run = runOf(candidate)
                const commit = runCommit(run)
                return (
                  <ChoiceCard
                    key={candidate.id}
                    verb={`Release #${candidate.number}`}
                    selected={candidate.id === selected}
                    onClick={() => setSelected(candidate.id)}
                    className="min-h-0"
                    logo={run && <RunActorMark run={run} remote={remote} />}
                    title={
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="numeric shrink-0">Release #{candidate.number}</span>
                        {run && (
                          <span className="truncate font-normal text-muted-foreground">
                            {runTitle(run)}
                          </span>
                        )}
                      </span>
                    }
                    description={
                      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                        <ReleaseRevision revision={candidate.sourceRevision} />
                        <AuthorMark name={commit?.author} />
                        {commit?.subject && (
                          <span className="min-w-0 truncate text-muted-foreground">
                            {commit.subject}
                          </span>
                        )}
                        <span className="flex basis-full items-center gap-2">
                          <span>
                            built {relativeTime(candidate.createdAt)}
                            {run && ` · ${runTriggerLine(run)}`}
                          </span>
                          {candidate.pinned && <Tag icon={Pin}>Pinned</Tag>}
                        </span>
                      </span>
                    }
                  />
                )
              })}
            </div>
          )}
        </div>
      ) : (
        release && (
          <div className="space-y-5">
            <FormFacts>
              <FormFact label="Target">{target}</FormFact>
            </FormFacts>
            <div className="space-y-2">
              {liveRelease && (
                <ReleaseLine
                  release={liveRelease}
                  run={runOf(liveRelease)}
                  remote={remote}
                  status={<Status tone="running" label="Live" />}
                />
              )}
              <ArrowDown aria-hidden className="ml-2.5 size-4 text-muted-foreground" />
              <ReleaseLine release={release} run={runOf(release)} remote={remote} />
            </div>

            <section aria-label="Domains" className="space-y-1.5">
              <p className="text-body font-medium">
                {!domains
                  ? "Domains not confirmed"
                  : domains.length === 0
                    ? "The live release has no public domains"
                    : "Public domains on the live release"}
              </p>
              {domains && domains.length > 0 && (
                <ul className="space-y-1">
                  {domains.map((hostname) => (
                    <li key={hostname} className="flex min-w-0 items-center gap-2">
                      <Globe aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="font-mono text-xs wrap-anywhere text-foreground">
                        {hostname}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <Notice tone="warning" title="Databases and files are not rolled back">
              The application image, its variables and its configuration, including domain settings,
              move back. Anything a database or a persistent volume holds stays exactly as it is
              now, and so does a value read from a shared variable or a secret store, unless the
              reference pins a version.
              {copying &&
                ` Once the rollback finishes, each linked database is also restored as it was when release #${release.number} went live, into a side copy beside production for ${DATA_COPY_HOURS} hours.`}
            </Notice>

            {canCopy ? (
              <label htmlFor={copyId} className="flex min-h-11 items-start gap-3 text-hint">
                <Checkbox
                  id={copyId}
                  className="mt-0.5"
                  checked={withCopy}
                  disabled={busy}
                  onCheckedChange={(checked) => setWithCopy(checked === true)}
                />
                <span className="min-w-0">
                  <span className="block text-body font-medium">
                    Also restore the database as of this release into a side copy
                  </span>
                  <span className="mt-0.5 block leading-relaxed text-muted-foreground">
                    Production&apos;s data is not touched. {NOT_POINTED}
                  </span>
                </span>
              </label>
            ) : (
              release.dataCopy?.reason &&
              can("system.admin") && (
                <p className="text-hint text-muted-foreground">
                  No side copy of the database: {release.dataCopy.reason}
                </p>
              )
            )}
          </div>
        )
      )}
    </Modal>
  )
}

/**
 * One release as two lines: its number and run, then its commit — the sha,
 * who wrote it and what it says — with when it was built and who deployed it.
 */
function ReleaseLine({
  release,
  run,
  remote,
  status,
}: {
  release: DeploymentRelease
  run?: DeploymentEngineRun
  remote?: string
  status?: React.ReactNode
}) {
  const commit = runCommit(run)
  return (
    <div className="flex min-w-0 items-center gap-3">
      {run && <RunActorMark run={run} remote={remote} />}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="flex min-w-0 items-baseline gap-2 text-body font-medium">
          <span className="numeric shrink-0">Release #{release.number}</span>
          {run && (
            <span className="truncate font-normal text-muted-foreground">{runTitle(run)}</span>
          )}
        </p>
        <p className="flex min-w-0 items-center gap-1.5 text-hint text-muted-foreground">
          <ReleaseRevision revision={release.sourceRevision} />
          <AuthorMark name={commit?.author} />
          <span className="min-w-0 truncate">
            {commit?.subject ?? `built ${relativeTime(release.createdAt)}`}
          </span>
        </p>
      </div>
      {status}
    </div>
  )
}
