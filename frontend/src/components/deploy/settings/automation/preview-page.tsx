"use client"

import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { Warning } from "@/components/icons"
import { SourcePull } from "@/components/git/glyphs"
import { duration, relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { DeploymentPreview } from "@/lib/types"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow, GroupRule } from "@/components/choice-row"
import { FormFact, FormFacts, FormNote } from "@/components/form"
import { StepArrows, stepCommands, useSiblingSteps } from "@/components/detail-page"
import { BackLink } from "@/components/page"
import { Rail, RailLine, RailName, RailRow } from "@/components/rail"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { VerbBar } from "@/components/verbs"
import { Workspace } from "@/components/workspace/workspace"
import { useProject } from "@/components/deploy/project-context"
import {
  RunStatus,
  humanize,
  isActiveRun,
  runDurationSeconds,
  runTitle,
} from "@/components/deploy/vocabulary"
import { useAutomation } from "@/components/deploy/settings/automation/use-automation"
import { sourceHint } from "@/components/deploy/settings/automation/webhooks"
import {
  AddressLine,
  AuthorFace,
  PreviewTags,
  isolationOf,
  previewAddress,
  previewHref,
  usePreviewRuns,
  usePreviewVerbs,
} from "@/components/deploy/settings/automation/previews"

/**
 * One preview environment, `/deploy/[id]/settings/automation/previews/[preview]`:
 * the pull request, its author and commit, the environment and its isolation,
 * the address it answers at, and its runs, each opening its run page. A
 * preview stopped for isolation says why as the thing to act on.
 *
 * It was a sheet over the Automation settings until 0.9.22, with no address
 * to send anybody. It is a page in the project's frame now, with the way back
 * to Automation, and from `xl` the project's other previews beside it as a
 * rail, so the next one is one press away. On a phone it is the one pane.
 * Setting its own variables stays a sheet: that is a small form.
 */
export function PreviewPage() {
  const project = useProject()
  const params = useParams<{ preview: string }>()
  const id = Number(params.preview)
  const projectId = project.projectId
  const automation = useAutomation(projectId, project.environmentId, project.normalized)
  const source = sourceHint(project.configuration?.source, project.detail.deployment)
  const { verbsFor, variables } = usePreviewVerbs(projectId, automation, source)
  const { previews, approvals, triggers } = automation
  const list = previews.data ?? []
  const preview = list.find((one) => one.id === id)
  const back = `/deploy/${projectId}/settings/automation#previews`
  const triggerOf = (trigger: number) => triggers.data?.find((one) => one.id === trigger)
  const approvalOf = (one: DeploymentPreview) =>
    approvals.data?.find(
      (approval) =>
        approval.triggerId === one.triggerId && approval.providerRef === one.providerRef,
    )
  const router = useRouter()
  // The arrows and Alt+↑/↓ walk the rail's previews, as on every detail page;
  // on a phone, where the rail is not drawn, they are the way to the next.
  const steps = useSiblingSteps(
    list.map((one) => one.id),
    preview?.id,
    (next) => router.push(previewHref(projectId, next)),
  )

  return (
    <Workspace
      name="Preview"
      stateKey="deploy.preview"
      refresh={previews.refresh}
      commands={stepCommands("preview", steps)}
    >
      <div className="grid min-w-0 items-start gap-x-6 gap-y-4 xl:grid-cols-[auto_minmax(0,1fr)]">
        {/* The item before the rail in the document, the rail first on screen. */}
        <div className="min-w-0 space-y-6 xl:col-start-2 xl:row-start-1">
          <div className="flex min-w-0 items-center justify-between gap-3">
            <p className="text-hint text-muted-foreground">
              <BackLink href={back}>Automation</BackLink>
            </p>
            <StepArrows what="preview" previous={steps.previous} next={steps.next} />
          </div>
          {previews.error && !previews.data ? (
            <ErrorState error={previews.error} onRetry={previews.refresh} retryable />
          ) : !previews.data ? (
            <ChoiceListSkeleton rows={3} />
          ) : !preview ? (
            <EmptyState
              icon={SourcePull}
              title="No such preview"
              description="It was removed when its pull request closed, or the link names one this project never had."
              action={
                <Link
                  href={back}
                  className="rounded-sm text-body font-medium text-brand focus-ring hover:underline"
                >
                  Back to Automation
                </Link>
              }
            />
          ) : (
            <PreviewDetail
              key={preview.id}
              projectId={projectId}
              preview={preview}
              author={preview.author ?? approvalOf(preview)?.author}
              revision={preview.revision ?? approvalOf(preview)?.revision}
              trigger={triggerOf(preview.triggerId)}
              verbs={verbsFor(preview)}
            />
          )}
        </div>
        <Rail
          slot="preview-rail"
          label="Preview environments"
          className="xl:sticky xl:top-4 xl:col-start-1 xl:row-start-1 xl:max-h-[calc(100dvh-12rem)] xl:self-start"
          caption={
            !previews.data && !previews.error
              ? "Reading the previews…"
              : `${list.length} ${list.length === 1 ? "preview" : "previews"}`
          }
          rows={list}
          keyOf={(one) => String(one.id)}
          current={(one) => one.id === id}
          loading={previews.loading && !previews.data}
          error={previews.data ? undefined : (previews.error ?? undefined)}
          onRetry={previews.refresh}
          row={(one, on) => (
            <RailRow
              item={String(one.id)}
              name={one.environmentSlug}
              label={`${one.environmentSlug}, PR #${one.providerRef}`}
              current={on}
              href={previewHref(projectId, one.id)}
              quiet={one.state !== "open"}
              mark={
                <AuthorFace
                  login={one.author ?? approvalOf(one)?.author}
                  trigger={triggerOf(one.triggerId)}
                />
              }
            >
              <RailName current={on} mono>
                {one.environmentSlug}
              </RailName>{" "}
              <RailLine>
                PR #{one.providerRef} · {humanize(one.state)}
              </RailLine>
            </RailRow>
          )}
        />
        {variables}
      </div>
    </Workspace>
  )
}

function PreviewDetail({
  projectId,
  preview,
  author,
  revision,
  trigger,
  verbs,
}: {
  projectId: number
  preview: DeploymentPreview
  author?: string
  revision?: string
  trigger: Parameters<typeof AuthorFace>[0]["trigger"]
  verbs: ReturnType<ReturnType<typeof usePreviewVerbs>["verbsFor"]>
}) {
  const runs = usePreviewRuns(projectId, preview.environmentId, 5_000)
  const isolation = isolationOf(preview)
  const address =
    preview.state === "open" ? previewAddress(trigger, preview.providerRef, preview) : undefined
  const list = runs.data?.runs ?? []
  return (
    <div className="flex min-w-0 flex-col gap-6" data-slot="preview-detail">
      <section
        aria-label={`About ${preview.environmentSlug}`}
        className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3"
      >
        <AuthorFace login={author} trigger={trigger} className="size-10" />
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-lg/6 font-semibold tracking-tight">
            <span className={cn("font-mono", preview.state !== "open" && "text-muted-foreground")}>
              {preview.environmentSlug}
            </span>
            <span className="text-body font-normal text-muted-foreground">
              Pull request #{preview.providerRef}
              {preview.title && ` · ${preview.title}`}
            </span>
          </h2>
          <FormFacts>
            {author && <FormFact label="By">{author}</FormFact>}
            {revision && (
              <FormFact label="Revision" mono>
                {revision.slice(0, 12)}
              </FormFact>
            )}
            <FormFact label="Environment">#{preview.environmentId}</FormFact>
            <FormFact label="Updated">{relativeTime(preview.updatedAt)}</FormFact>
          </FormFacts>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-hint">
            {address && (
              <AddressLine url={address} published={preview.address?.published ?? true} />
            )}
            <PreviewTags preview={preview} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <Status tone={isolation.tone} label={isolation.label} />
          {verbs.length > 0 && (
            <VerbBar verbs={verbs} menuLabel={`Actions for ${preview.environmentSlug}`} />
          )}
        </div>
      </section>
      {isolation.note && (
        <Notice
          tone={isolation.tone === "danger" ? "danger" : "warning"}
          icon={Warning}
          title={
            isolation.tone === "danger"
              ? "Deployments are blocked"
              : "Approve its revision again before deploying"
          }
        >
          {isolation.note}
        </Notice>
      )}
      {runs.error && !runs.data ? (
        <ErrorState error={runs.error} onRetry={runs.refresh} />
      ) : runs.loading && !runs.data ? (
        <ChoiceListSkeleton rows={3} />
      ) : list.length === 0 ? (
        <FormNote>Nothing has run here yet — deploy the preview to build its revision.</FormNote>
      ) : (
        <section className="space-y-2">
          <GroupRule label="Runs" count={list.length} />
          <ChoiceList aria-label={`Runs of ${preview.environmentSlug}`}>
            {list.map((run) => (
              <ChoiceRow
                key={run.id}
                href={`/deploy/${projectId}/runs/${run.id}`}
                verb={`Open ${runTitle(run)}`}
                busy={isActiveRun(run.state)}
                title={runTitle(run)}
                description={relativeTime(run.requestedAt)}
                trailing={
                  <>
                    <RunStatus state={run.state} />
                    <span className="numeric w-16 text-right text-hint whitespace-nowrap text-muted-foreground">
                      {duration(runDurationSeconds(run))}
                    </span>
                  </>
                }
              />
            ))}
          </ChoiceList>
        </section>
      )}
    </div>
  )
}
