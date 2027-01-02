"use client"

import { TextLink } from "@/components/inline-link"
import { useParams } from "next/navigation"
import { Warning } from "@/components/icons"
import { SourcePull } from "@/components/git/glyphs"
import { duration, relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { DeploymentPreview } from "@/lib/types"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow, GroupRule } from "@/components/choice-row"
import { FormFact, FormFacts, FormNote } from "@/components/form"
import { BackLink } from "@/components/page"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { VerbBar } from "@/components/verbs"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useProject } from "@/components/deploy/project-context"
import { RunActorMark } from "@/components/deploy/run-marks"
import {
  RunStatus,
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
 * to Automation. The preview and its runs use the full width.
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
  const preview = previews.data?.find((one) => one.id === id)
  const back = `/deploy/${projectId}/settings/automation#previews`
  const triggerOf = (trigger: number) => triggers.data?.find((one) => one.id === trigger)
  const approvalOf = (one: DeploymentPreview) =>
    approvals.data?.find(
      (approval) =>
        approval.triggerId === one.triggerId && approval.providerRef === one.providerRef,
    )

  return (
    <Workspace name="Preview" stateKey="deploy.preview" refresh={previews.refresh}>
      <div className="min-w-0 space-y-6">
        <div className="flex items-center justify-between gap-2 text-hint text-muted-foreground">
          <BackLink href={back}>Automation</BackLink>
          <span className="max-sm:hidden">
            <WorkspaceHelp />
          </span>
        </div>
        {previews.error && !previews.data ? (
          <ErrorState
            what="this preview"
            error={previews.error}
            onRetry={previews.refresh}
            retryable
          />
        ) : !previews.data ? (
          <ChoiceListSkeleton rows={3} />
        ) : !preview ? (
          <EmptyState
            icon={SourcePull}
            title="No such preview"
            description="It was removed when its pull request closed, or the link names one this project never had."
            action={
              <TextLink href={back} className="text-body font-medium">
                Back to Automation
              </TextLink>
            }
          />
        ) : (
          <PreviewDetail
            key={preview.id}
            projectId={projectId}
            remote={project.detail.deployment.sourceRemote}
            preview={preview}
            author={preview.author ?? approvalOf(preview)?.author}
            revision={preview.revision ?? approvalOf(preview)?.revision}
            trigger={triggerOf(preview.triggerId)}
            verbs={verbsFor(preview)}
          />
        )}
        {variables}
      </div>
    </Workspace>
  )
}

function PreviewDetail({
  projectId,
  remote,
  preview,
  author,
  revision,
  trigger,
  verbs,
}: {
  projectId: number
  remote?: string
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
    <div className="@container/preview flex min-w-0 flex-col gap-6" data-slot="preview-detail">
      <section
        aria-label={`About ${preview.environmentSlug}`}
        className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3 wrap-anywhere @max-3xl/preview:grid @max-3xl/preview:grid-cols-start-main"
      >
        <AuthorFace login={author} trigger={trigger} className="size-10" />
        <div className="min-w-0 flex-1 space-y-1 @max-3xl/preview:contents">
          <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-title font-semibold">
            <span className={cn("font-id", preview.state !== "open" && "text-muted-foreground")}>
              {preview.environmentSlug}
            </span>
            <span className="text-body font-normal text-muted-foreground">
              Pull request #{preview.providerRef}
              {preview.title && ` · ${preview.title}`}
            </span>
          </h2>
          <FormFacts className="@max-3xl/preview:col-span-full @max-3xl/preview:*:flex-wrap @max-3xl/preview:[&_.truncate]:whitespace-normal">
            {author && <FormFact label="By">{author}</FormFact>}
            {revision && (
              <FormFact label="Revision" mono>
                {revision.slice(0, 12)}
              </FormFact>
            )}
            <FormFact label="Environment">#{preview.environmentId}</FormFact>
            <FormFact label="Updated">{relativeTime(preview.updatedAt)}</FormFact>
          </FormFacts>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-hint @max-3xl/preview:col-span-full @max-3xl/preview:pointer-coarse:has-[a]:min-h-[36px] @max-3xl/preview:[&_.truncate]:whitespace-normal">
            {address && (
              <AddressLine
                url={address}
                published={preview.address?.published ?? true}
                standalone
              />
            )}
            <PreviewTags preview={preview} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3 @max-3xl/preview:col-span-full @max-3xl/preview:flex-wrap">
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
        <ErrorState
          what="the deployments of this preview"
          error={runs.error}
          onRetry={runs.refresh}
        />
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
                leading={<RunActorMark run={run} remote={remote} />}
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
