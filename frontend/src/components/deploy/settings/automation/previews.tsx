"use client"

import { useState } from "react"
import { Copy, External, Key, Play, Warning } from "@/components/icons"
import { SourceBranch, SourcePull } from "@/components/git/glyphs"
import { get, post } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type {
  DeploymentPreview,
  DeploymentPreviewApproval,
  DeploymentRunsPage,
  DeploymentTrigger,
} from "@/lib/types"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow, GroupRule } from "@/components/choice-row"
import { Fact, FactLine } from "@/components/fact-line"
import { Field, FormFact, FormFacts, FormNote } from "@/components/form"
import { ForgeFace } from "@/components/git/marks"
import { Modal } from "@/components/modal"
import { Well } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { SidePanel } from "@/components/side-panel"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { Status, type DotTone } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { useConfirm } from "@/components/confirm-dialog"
import { VerbActions, type Verb } from "@/components/verbs"
import { SettingSection } from "@/components/settings/setting-card"
import { useColumnWidth } from "@/hooks/use-column-width"
import { VariablesPanel } from "@/components/deploy/settings/variables"
import { DeploymentRuns } from "@/components/deploy/run-marks"
import {
  RunStatus,
  hostOf,
  humanize,
  isActiveRun,
  MENU_ROW,
  rowVerbs,
} from "@/components/deploy/vocabulary"
import type { Automation } from "@/components/deploy/settings/automation/use-automation"
import type { SourceHint } from "@/components/deploy/settings/automation/webhooks"
import { PROVIDERS } from "@/components/deploy/settings/automation/marks"

/**
 * Preview environments — a copy of the project per pull request, each built
 * only after an administrator has looked at the revision.
 *
 * Revisions waiting for that look come first, drawn as the person who opened
 * the pull request, with a fork said out loud: code from outside the
 * repository is the one fact to weigh before approving. Then the previews
 * themselves, as cards that open their own page (`preview-page`), each with its runs as a
 * strip and a light round the card while one is building. A preview stopped
 * for isolation says why in the server's own sentence.
 */

export function isolationOf(preview: DeploymentPreview): {
  tone: DotTone
  label: string
  note?: string
  blocked: boolean
} {
  if (preview.isolationStatus === "pending") {
    return {
      tone: "danger",
      label: "Isolation incomplete",
      blocked: true,
      note:
        "This older preview may share production resources. Deployments are blocked while its " +
        "containers and route are isolated. Cleanup retries automatically; check Docker and proxy " +
        "availability if it remains blocked.",
    }
  }
  if (preview.isolationStatus === "quarantined") {
    return {
      tone: "stopped",
      label: "Stopped for isolation",
      blocked: true,
      note:
        "The previous runtime is stopped and stored data is retained. Redeliver the pull request " +
        "event, approve its revision, and configure preview settings before deploying again.",
    }
  }
  return {
    tone: preview.state === "open" ? "running" : "stopped",
    label: humanize(preview.state),
    blocked: false,
  }
}

/**
 * Where the pull request lives on its forge, when the repository says which:
 * on the project's own host when the webhook is for the forge the project is
 * cloned from — a self-hosted GitLab is not gitlab.com — else the public one.
 */
export function pullRequestUrl(
  trigger: DeploymentTrigger | undefined,
  ref: string,
  source: SourceHint,
) {
  const repository = trigger?.config.repository
  if (!trigger || !repository) return undefined
  const provider = trigger.provider || trigger.kind
  const host =
    (source.provider === provider ? source.host : undefined) ??
    PROVIDERS.find((one) => one.key === provider)?.host
  if (!host) return undefined
  switch (provider) {
    case "github":
      return `https://${host}/${repository}/pull/${ref}`
    case "gitlab":
      return `https://${host}/${repository}/-/merge_requests/${ref}`
    case "bitbucket":
      return `https://${host}/${repository}/pull-requests/${ref}`
    case "gitea":
      return `https://${host}/${repository}/pulls/${ref}`
    default:
      return undefined
  }
}

/**
 * The address a preview answers at: the one the engine published for it — a
 * port on this host's tailnet node, or the route it holds — else its
 * webhook's pattern with its number in, which is what the engine will
 * publish once the preview is built.
 */
export function previewAddress(
  trigger: DeploymentTrigger | undefined,
  ref: string,
  preview?: DeploymentPreview,
) {
  if (preview?.address?.url) return preview.address.url
  const pattern = trigger?.config.previewDomain
  return pattern ? `https://${pattern.replace("{number}", ref)}` : undefined
}

/**
 * Where a preview lives, as the marks a row carries: on the tailnet rather
 * than the internet, and running production's variables rather than its own.
 */
export function PreviewTags({ preview }: { preview: DeploymentPreview }) {
  return (
    <>
      {preview.address?.kind === "tailnet" && <Tag>tailnet</Tag>}
      {preview.variablesCopiedRevision && <Tag>production variables</Tag>}
    </>
  )
}

/** The address as a line: a link once it answers, the bare words before then. */
export function AddressLine({
  url,
  published,
  standalone,
}: {
  url: string
  published: boolean
  standalone?: boolean
}) {
  const host = hostOf(url) ?? url
  if (!published)
    return (
      <span title="Not reachable until the preview is deployed" className="truncate font-id">
        {host}
      </span>
    )
  // Inline rather than an inline flex box: inside the card's one truncating
  // line a flex box is one piece, and the ellipsis took the whole address
  // with it — "PR #42 · …" — where it should only shorten its end.
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "rounded-sm font-id text-foreground underline-offset-2 focus-ring hover:underline",
        standalone && "hit-area",
      )}
    >
      {host}
      <External aria-hidden className="ml-1 inline-block size-3 align-[-1px]" />
    </a>
  )
}

/** Who opened the pull request, as their forge draws them; the pull request's glyph when nobody is named. */
export function AuthorFace({
  login,
  trigger,
  className,
}: {
  login?: string
  trigger?: DeploymentTrigger
  className?: string
}) {
  return login ? (
    <ForgeFace login={login} provider={trigger?.provider || trigger?.kind} className={className} />
  ) : (
    <ProductLogo size="sm" fallback={SourcePull} className={className} />
  )
}

function forkOf(approval: DeploymentPreviewApproval) {
  return (
    Boolean(approval.headRepository) &&
    approval.headRepository.toLowerCase() !== approval.repository.toLowerCase()
  )
}

export function Previews({
  projectId,
  automation,
  source,
  onTurnOn,
}: {
  projectId: number
  automation: Automation
  source: SourceHint
  /** Opens Add webhook with pull-request previews already on. */
  onTurnOn: () => void
}) {
  const { can } = useAuth()
  const canAdmin = can("system.admin")
  const { confirm, dialog } = useConfirm()
  const { approvals, previews, triggers } = automation
  const [reviewing, setReviewing] = useState<DeploymentPreviewApproval>()
  // A card's facts and readings share one line where the lists' own column
  // has room for both, and the readings take a second line where it has not.
  const [column, columnWidth] = useColumnWidth("rem")
  const wide = columnWidth >= 35
  const triggerOf = (id: number) => triggers.data?.find((trigger) => trigger.id === id)
  const approvalOf = (preview: DeploymentPreview) =>
    approvals.data?.find(
      (approval) =>
        approval.triggerId === preview.triggerId && approval.providerRef === preview.providerRef,
    )

  const reject = (approval: DeploymentPreviewApproval) =>
    confirm({
      title: `Reject PR ${approval.providerRef}`,
      confirmLabel: "Reject",
      subject: {
        mark: <AuthorFace login={approval.author} trigger={triggerOf(approval.triggerId)} />,
        name: `PR ${approval.providerRef} · ${approval.author || "unknown author"}`,
        facts: (
          <FormFact label="Revision" mono>
            {approval.revision.slice(0, 7)}
          </FormFact>
        ),
      },
      description: "This revision will not build. A later revision can still be approved.",
      action: async () => {
        await post(`/deploy/${projectId}/previews/approvals/${approval.id}/reject`, {
          revision: approval.revision,
        })
        approvals.refresh()
      },
    })

  const { verbsFor, deploying, setVariablesFor, variables } = usePreviewVerbs(
    projectId,
    automation,
    source,
  )

  // Awaiting a decision, or approved but never set up — the two a reader has
  // to act on. A rejected one stays until a later revision replaces it.
  const pending = (approvals.data ?? []).filter(
    (approval) => approval.state === "pending" || !approval.configured,
  )
  const list = previews.data ?? []
  const previewTriggers = (triggers.data ?? []).filter((trigger) => trigger.config.preview)
  const patterns = [
    ...new Set(previewTriggers.map((trigger) => trigger.config.previewDomain).filter(Boolean)),
  ]
  const offer = canAdmin && triggers.data !== undefined && previewTriggers.length === 0

  // One line: the address previews are given while a webhook creates them,
  // why there are none while none does. That each revision is approved first
  // is the "Awaiting review" group itself, and the option that turns them on.
  return (
    <SettingSection
      id="previews"
      sectionPending={automation.previewsPending}
      title="Preview environments"
      state={
        previewTriggers.length === 0
          ? "Off — no webhook creates them"
          : patterns.length > 0 && (
              <span className="font-id text-foreground">{patterns.join(", ")}</span>
            )
      }
      actions={
        offer &&
        list.length > 0 && (
          <Button size="sm" variant="ghost" onClick={onTurnOn}>
            <SourcePull className="size-3.5" /> Turn on previews
          </Button>
        )
      }
    >
      <div ref={column} className="min-w-0 space-y-5">
        {approvals.error && !approvals.data && (
          <ErrorState
            what="the pull requests waiting for review"
            error={approvals.error}
            onRetry={approvals.refresh}
          />
        )}
        {pending.length > 0 && (
          <section className="space-y-2">
            <GroupRule
              label="Awaiting review"
              count={pending.filter((a) => a.state === "pending").length}
            />
            <ChoiceList aria-label="Revisions awaiting review">
              {pending.map((approval, index) => (
                <ApprovalCard
                  key={approval.id}
                  index={index}
                  approval={approval}
                  trigger={triggerOf(approval.triggerId)}
                  wide={wide}
                  canReview={canAdmin}
                  onReview={() => setReviewing(approval)}
                  onReject={() => reject(approval)}
                />
              ))}
            </ChoiceList>
          </section>
        )}

        {previews.loading && !previews.data ? (
          <ChoiceListSkeleton rows={2} />
        ) : previews.error && !previews.data ? (
          <ErrorState
            what="the preview environments"
            error={previews.error}
            onRetry={previews.refresh}
          />
        ) : list.length === 0 ? (
          // The head says whether a webhook creates them; this says when one
          // appears, which is the question an empty list leaves.
          <EmptyState
            icon={SourcePull}
            title="No preview environments"
            description="One per pull request, after you approve its revision."
            action={
              offer && (
                <Button size="sm" variant="outline" onClick={onTurnOn}>
                  Turn on previews
                </Button>
              )
            }
            className="py-8"
          />
        ) : (
          <section className="space-y-2">
            {pending.length > 0 && <GroupRule label="Environments" count={list.length} />}
            <ChoiceList aria-label="Preview environments">
              {list.map((preview, index) => (
                <PreviewCard
                  key={preview.id}
                  index={index}
                  projectId={projectId}
                  preview={preview}
                  approval={approvalOf(preview)}
                  trigger={triggerOf(preview.triggerId)}
                  wide={wide}
                  deploying={deploying === preview.id}
                  verbs={verbsFor(preview)}
                />
              ))}
            </ChoiceList>
          </section>
        )}
      </div>

      <ReviewModal
        projectId={projectId}
        approval={reviewing}
        trigger={reviewing ? triggerOf(reviewing.triggerId) : undefined}
        source={source}
        onClose={() => setReviewing(undefined)}
        onApproved={(preview) => {
          setReviewing(undefined)
          approvals.refresh()
          previews.refresh()
          setVariablesFor(preview)
        }}
      />
      {variables}
      {dialog}
    </SettingSection>
  )
}

/**
 * One revision waiting for a decision, on one line: drawn as the person who
 * opened it, named by its pull request with where it stands beside it, and
 * with who opened it, the repository and branch it comes from, its commit and
 * when it asked under the name. A fork is said at the other end, where the
 * end of the line cannot cut it off: code from outside the repository is the
 * one fact to weigh before approving.
 *
 * One line, so Reject stands on the card's middle: the branch, the fork, the
 * commit and the time were a second band under the name, which left it level
 * with the name over an empty corner. A column too narrow for that line keeps
 * a second one for the state and the fork, and lets the facts wrap.
 *
 * Reviewing opens the approval, so the card is lit; Reject is the one other
 * thing to do, in the card's own slot. A rejected revision stays drawn with
 * nothing to press.
 */
function ApprovalCard({
  approval,
  index,
  trigger,
  wide,
  canReview,
  onReview,
  onReject,
}: {
  approval: DeploymentPreviewApproval
  index: number
  trigger?: DeploymentTrigger
  /** Whether the list's column has room for the card's one line. */
  wide: boolean
  canReview: boolean
  onReview: () => void
  onReject: () => void
}) {
  const rejected = approval.state === "rejected"
  const stateLook = "shrink-0 animate-rise font-normal"
  // Keyed on the decision, so a rejection rises into place over the request.
  const status = rejected ? (
    <Status key="rejected" tone="stopped" label="Rejected" className={stateLook} />
  ) : approval.state === "pending" ? (
    <Status key="pending" tone="warning" label="Awaiting approval" className={stateLook} />
  ) : (
    <Status key="setup" tone="warning" label="Setup incomplete" className={stateLook} />
  )
  const fork = forkOf(approval) && <Tag tone="warning">fork</Tag>
  return (
    <ChoiceRow
      verb={`Review revision · PR ${approval.providerRef}`}
      index={index}
      onSelect={onReview}
      disabled={rejected || !canReview}
      // Rejected is said by its status and the muted ink (FND-07).
      leading={
        <AuthorFace
          login={approval.author}
          trigger={trigger}
          className={cn(rejected && "grayscale")}
        />
      }
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn("min-w-0 truncate", rejected && "text-muted-foreground")}>
            PR {approval.providerRef}
          </span>
          {wide && status}
        </span>
      }
      description={
        <FactLine nowrap={wide}>
          <Fact>{approval.author || "unknown author"}</Fact>
          <Fact mono>{approval.headRepository || approval.repository}</Fact>
          {approval.headRef && (
            <Fact mono>
              <span className="inline-flex max-w-full min-w-0 items-center gap-1">
                <SourceBranch aria-hidden className="size-3 shrink-0" />
                <span className="truncate">{approval.headRef}</span>
              </span>
            </Fact>
          )}
          <Fact code>{approval.revision.slice(0, 7)}</Fact>
          <Fact>{relativeTime(approval.updatedAt)}</Fact>
        </FactLine>
      }
      trailing={wide && fork}
      actions={
        approval.state === "pending" &&
        canReview && (
          <Button
            size="xs"
            variant="ghost"
            className="text-destructive hover:text-destructive"
            onClick={onReject}
          >
            Reject
          </Button>
        )
      }
    >
      {!wide && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-hint text-muted-foreground sm:pl-11">
          {status}
          {fork}
        </div>
      )}
    </ChoiceRow>
  )
}

/**
 * Approving a revision: who wrote it, where it comes from and goes to, the
 * exact commit, and a way to read it on the forge first. Approving builds
 * nothing and deletes nothing — it lets this one revision build — so the
 * command wears the brand, not the red of a confirmation.
 */
function ReviewModal({
  projectId,
  approval,
  trigger,
  source,
  onClose,
  onApproved,
}: {
  projectId: number
  approval?: DeploymentPreviewApproval
  trigger?: DeploymentTrigger
  source: SourceHint
  onClose: () => void
  onApproved: (preview: DeploymentPreview) => void
}) {
  const [busy, setBusy] = useState(false)
  const approve = async () => {
    if (!approval) return
    setBusy(true)
    try {
      const result = await post<{ preview: DeploymentPreview }>(
        `/deploy/${projectId}/previews/approvals/${approval.id}/approve`,
        { revision: approval.revision, deploy: false },
      )
      notify.success(`PR ${approval.providerRef} approved`)
      onApproved(result.preview)
    } catch (error) {
      notify.error("Could not approve the revision", error)
    } finally {
      setBusy(false)
    }
  }
  const url = approval ? pullRequestUrl(trigger, approval.providerRef, source) : undefined
  const fork = approval ? forkOf(approval) : false
  return (
    <Modal
      open={approval !== undefined}
      onOpenChange={(open) => !open && !busy && onClose()}
      title={`Approve PR ${approval?.providerRef ?? ""}`}
      description="Allow this revision to build and run on your server."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void approve()} pending={busy}>
            Approve and configure
          </Button>
        </>
      }
    >
      {approval && (
        <div className="space-y-4">
          <div className="flex min-w-0 items-center gap-3">
            <AuthorFace login={approval.author} trigger={trigger} />
            <div className="min-w-0 space-y-0.5">
              <p className="truncate text-body font-medium">
                {approval.author || "Unknown author"}
              </p>
              <FormFacts>
                <FormFact label="From" mono>
                  {approval.headRepository || approval.repository}
                </FormFact>
                {approval.headRef && (
                  <FormFact label="Branch" mono>
                    {approval.headRef}
                  </FormFact>
                )}
                <FormFact label="Into" mono>
                  {approval.repository}
                </FormFact>
              </FormFacts>
            </div>
          </div>
          {fork && (
            <Notice tone="warning" icon={Warning} title="This revision comes from a fork">
              Its code was written outside {approval.repository}. Read it before it runs on this
              server.
            </Notice>
          )}
          <Field
            label="Revision"
            trailing={
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => void copyText(approval.revision, "Revision copied")}
              >
                <Copy /> Copy
              </Button>
            }
          >
            <Well className="break-all select-all">{approval.revision}</Well>
          </Field>
          {url && (
            <Button size="sm" variant="outline" asChild>
              <a href={url} target="_blank" rel="noreferrer">
                <External className="size-3.5" /> Open the pull request
              </a>
            </Button>
          )}
          <FormNote>
            It starts with empty storage and its own variables; the next revision asks again.
          </FormNote>
        </div>
      )}
    </Modal>
  )
}

/** A preview environment's last runs, polled like a backup job's. */
export function usePreviewRuns(
  projectId: number,
  environmentId: number | undefined,
  intervalMs: number,
) {
  return usePoll(
    (signal) =>
      get<DeploymentRunsPage>(
        `/deploy/${projectId}/runs`,
        { view: "engine", environment: environmentId, limit: 14 },
        signal,
      ),
    intervalMs,
    [projectId, environmentId],
    { enabled: environmentId !== undefined },
  )
}

/**
 * One preview as a card that opens its sheet, on one line: its author's face,
 * its slug with whether it is open and isolated beside it, and under them the
 * pull request, the address it answers at while it is open — a link once it
 * does — its title, author and commit. At its other end are how its last run
 * went and its last runs as a strip.
 *
 * One line, so the verbs stand on the card's middle: the address, the strip,
 * its tags and when it last changed were a second band under the name, which
 * left the verbs level with the name over an empty corner. The address comes
 * before the title because a title runs to any length and is the part the
 * line should lose; the tags and the time are the sheet's alone now. The
 * strip keeps fourteen squares' width however few it holds, so down a list
 * the strips are one column and the states end on one edge.
 *
 * A preview stopped for isolation keeps a second band for the server's
 * sentence saying why — that is the thing to act on, and no line has room
 * for it. A column too narrow for the one line keeps a second one for the
 * readings and the strip, and lets the facts wrap.
 */
function PreviewCard({
  index,
  projectId,
  preview,
  approval,
  trigger,
  wide,
  deploying,
  verbs,
}: {
  index: number
  projectId: number
  preview: DeploymentPreview
  approval?: DeploymentPreviewApproval
  trigger?: DeploymentTrigger
  /** Whether the list's column has room for the card's one line. */
  wide: boolean
  deploying: boolean
  verbs: Verb[]
}) {
  const runs = usePreviewRuns(projectId, preview.environmentId, 15_000)
  const recent = runs.data?.runs ?? []
  const active = recent.find((run) => isActiveRun(run.state))
  const isolation = isolationOf(preview)
  const open = preview.state === "open"
  const address = open ? previewAddress(trigger, preview.providerRef, preview) : undefined
  // The dashboard's own record of the pull request, once Test this pull
  // request wrote one; a webhook preview knows only what its approval said.
  const author = preview.author ?? approval?.author
  const revision = preview.revision ?? approval?.revision
  // Each rises into its new state: a run starting, the run it ended as, the
  // preview opening, closing or being stopped for isolation.
  const reading = active ? (
    // Said as the webhook card says its own: the run, not its stage. The
    // stage made the far end long enough to take the line the name and
    // facts need, and the run page draws it as the release path.
    <span key={`active-${active.id}`} className="flex animate-rise">
      <TextShimmer className="pr-0.5 text-xs font-medium whitespace-nowrap">
        {`Deploying #${active.runNumber}`}
      </TextShimmer>
    </span>
  ) : (
    recent[0] && (
      <span key={`${recent[0].id}-${recent[0].state}`} className="flex animate-rise">
        <RunStatus state={recent[0].state} />
      </span>
    )
  )
  const strip = recent.length > 0 && <DeploymentRuns runs={recent} />
  return (
    <ChoiceRow
      verb={`Open ${preview.environmentSlug}`}
      className={MENU_ROW}
      index={index}
      href={previewHref(projectId, preview.id)}
      busy={deploying || Boolean(active)}
      // A closed preview is said by its state and the name's muted ink (FND-07).
      leading={<AuthorFace login={author} trigger={trigger} />}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn("min-w-0 truncate font-id", !open && "text-muted-foreground")}>
            {preview.environmentSlug}
          </span>
          <Status
            key={isolation.label}
            tone={isolation.tone}
            label={isolation.label}
            className="shrink-0 animate-rise font-normal"
          />
        </span>
      }
      description={
        <FactLine>
          <Fact>PR #{preview.providerRef}</Fact>
          {address && (
            <Fact>
              <AddressLine url={address} published={preview.address?.published ?? true} />
            </Fact>
          )}
          {preview.title && (
            <Fact className="wrap-anywhere whitespace-normal">{preview.title}</Fact>
          )}
          {author && <Fact>{author}</Fact>}
          {revision && <Fact code>{revision.slice(0, 7)}</Fact>}
        </FactLine>
      }
      trailing={
        wide && (
          <span className="flex items-center gap-4">
            {reading}
            <span className="flex w-27.5 justify-end">{strip}</span>
          </span>
        )
      }
      actions={
        verbs.length > 0 && (
          <VerbActions
            dim
            verbs={rowVerbs(verbs, wide)}
            menuLabel={`Actions for ${preview.environmentSlug}`}
          />
        )
      }
    >
      {(!wide || isolation.note) && (
        <div className="space-y-2 sm:pl-11">
          {!wide && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2 text-hint text-muted-foreground">
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {reading || "Not deployed yet"}
              </span>
              {strip}
            </div>
          )}
          {isolation.note && (
            <FormNote
              tone={isolation.tone === "danger" ? "danger" : "warning"}
              className="max-w-prose"
            >
              {isolation.note}
            </FormNote>
          )}
        </div>
      )}
    </ChoiceRow>
  )
}

/** A preview's own page, under the project's Automation settings. */
export function previewHref(projectId: number, previewId: number) {
  return `/deploy/${projectId}/settings/automation/previews/${previewId}`
}

/**
 * What can be done to a preview, held once for the list and for the
 * preview's own page: deploy it, set its own variables (a small form, in a
 * sheet over either), and open its pull request on its forge.
 */
export function usePreviewVerbs(projectId: number, automation: Automation, source: SourceHint) {
  const { can } = useAuth()
  const canAdmin = can("system.admin")
  const { previews, triggers } = automation
  const [variablesFor, setVariablesFor] = useState<DeploymentPreview>()
  const [deploying, setDeploying] = useState<number>()
  const triggerOf = (id: number) => triggers.data?.find((trigger) => trigger.id === id)

  const deploy = async (preview: DeploymentPreview) => {
    setDeploying(preview.id)
    try {
      await post(`/deploy/${projectId}/environments/${preview.environmentId}/runs`, {
        operation: "deploy",
      })
      notify.success("Preview deployment queued")
      previews.refresh()
    } catch (error) {
      notify.error("Could not deploy preview", error)
    } finally {
      setDeploying(undefined)
    }
  }

  const verbsFor = (preview: DeploymentPreview): Verb[] => {
    const isolation = isolationOf(preview)
    const url = pullRequestUrl(triggerOf(preview.triggerId), preview.providerRef, source)
    const open = preview.state === "open"
    return [
      ...(open && can("service.control")
        ? [
            {
              key: "deploy",
              label: "Deploy preview",
              icon: Play,
              inline: true,
              disabled: deploying !== undefined || isolation.blocked,
              run: () => void deploy(preview),
            },
          ]
        : []),
      ...(open && canAdmin
        ? [
            {
              key: "variables",
              label: "Variables",
              icon: Key,
              inline: true,
              run: () => setVariablesFor(preview),
            },
          ]
        : []),
      ...(url
        ? [
            {
              key: "pull-request",
              label: "Open pull request",
              icon: External,
              run: () => void window.open(url, "_blank", "noopener"),
            },
          ]
        : []),
    ]
  }

  const variables = (
    <SidePanel
      open={variablesFor !== undefined}
      onOpenChange={(open) => !open && setVariablesFor(undefined)}
      title={`Preview ${variablesFor?.providerRef ?? ""} variables`}
      description="Configure values used only by this preview before deploying."
      size="lg"
    >
      {variablesFor && (
        <VariablesPanel projectId={projectId} environmentId={variablesFor.environmentId} compact />
      )}
    </SidePanel>
  )
  return { verbsFor, deploying, setVariablesFor, variables }
}
