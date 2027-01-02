"use client"

import Link from "@/components/link"
import { ArrowLeftRight, ArrowRight, Database, Globe, Key, LockClosed } from "@/components/icons"
import { EmptyNote, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Page, PageContext } from "@/components/page"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { useTabTitle } from "@/components/shell/tab-title"
import type { ProjectDetail } from "@/components/deploy/project-context"
import { useStandaloneProjectNav } from "@/components/deploy/project-shell"
import type { ComparisonAddress } from "@/components/deploy/comparison-address"
import { Status, type DotTone } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { ProductLogo, imageProduct } from "@/components/product-logo"
import { ReleaseRevision } from "@/components/deploy/release-revision"
import { Button } from "@/components/ui/button"
import { usePoll } from "@/hooks/use-poll"
import { ApiError, get } from "@/lib/api"
import { shortDigest, bytes, relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { PanelHeader } from "@/components/panel"
import type { GitTone } from "@/lib/git-status"
import type {
  DeploymentRelease,
  ReleaseComparisonResponse,
  ReleaseListChange,
  ReleaseUpdateStatus,
} from "@/lib/types"
import { CHANGE_TONE, sentence, shortRevision } from "@/components/deploy/vocabulary"
import { dataPointChanges } from "@/components/deploy/data-rollback-model"
import { DIFF_WASH } from "@/components/diff-view"

/** The upstream image's state, as the state it is (§4): a dot and the reader's words. */
const UPDATE_STATUS: Record<
  NonNullable<ReleaseUpdateStatus["state"]>,
  { tone: DotTone; label: string }
> = {
  current: { tone: "running", label: "up to date" },
  outdated: { tone: "warning", label: "newer image upstream" },
  unknown: { tone: "unknown", label: "unknown" },
  local: { tone: "stopped", label: "built here" },
  pinned: { tone: "running", label: "pinned by digest" },
}

/** The letter git prints for a changed file, for a changed setting. */
const LETTER: Record<ReleaseListChange["change"], string> = {
  added: "A",
  removed: "D",
  changed: "M",
  unchanged: "",
}

/** The diff view's own wash behind an added or a removed value. */
const WASH: Partial<Record<ReleaseListChange["change"], string>> = {
  added: DIFF_WASH.add,
  removed: DIFF_WASH.del,
}

type Change = {
  key: string
  name: React.ReactNode
  change: ReleaseListChange["change"]
  from?: string
  to?: string
  secret?: boolean
  /** A literal from the host — a variable's or a check's name — rather than a word. */
  mono?: boolean
  mark?: React.ReactNode
}

/**
 * What actually changed between a release and the one it is compared with,
 * and whether the artifacts a rollback would need are still on disk.
 * Variables appear by name and digest; their values are never read here.
 *
 * Read the way a diff is read: each change leads with the letter git prints
 * for a file — A, M, D in the `--git-*` hues, because a removed variable is a
 * change and not a failure (§3) — and its value is the old one struck through
 * beside the new one, on the diff view's own wash. A part of the release that
 * did not change is not drawn as a section saying so; one closing line names
 * them all. The releases are named as every other surface names them, by
 * number.
 *
 * The release list supplies display names only. The comparison always reads
 * the explicit pair, even if a newer release has gone live in the meantime.
 */
export function ReleaseComparisonPage({
  projectId,
  environmentId,
  releaseId,
  fromReleaseId,
  runId,
}: ComparisonAddress) {
  const project = usePoll(
    (signal) => get<ProjectDetail>(`/deploy/${projectId}`, { log: false }, signal),
    0,
    [projectId],
  )
  useStandaloneProjectNav(projectId, project.data)
  useTabTitle("What changed", project.data?.project.name)
  const deployment = project.data?.deployment
  const base = `/deploy/${projectId}/environments/${environmentId}/releases`
  const releases = usePoll((signal) => get<DeploymentRelease[]>(base, undefined, signal), 0, [base])
  const result = usePoll(
    (signal) =>
      get<ReleaseComparisonResponse>(
        `${base}/${releaseId}/comparison`,
        { from: fromReleaseId },
        signal,
      ),
    0,
    [base, releaseId, fromReleaseId],
  )
  const comparison = result.data?.comparison
  const unavailable =
    (result.error instanceof ApiError && [400, 404, 410].includes(result.error.status)) ||
    (result.data &&
      (comparison?.fromReleaseId !== fromReleaseId || comparison?.toReleaseId !== releaseId))
  const detail = comparison?.detail
  const from = releases.data?.find((release) => release.id === fromReleaseId)
  const to = releases.data?.find((release) => release.id === releaseId)
  const back = runId
    ? { href: `/deploy/${projectId}/runs/${runId}`, label: "Deployment" }
    : { href: `/deploy/${projectId}/deployments`, label: "Deployments" }

  const sections: { title: string; changes: Change[] }[] = detail
    ? [
        {
          title: "Runtime and source",
          changes: detail.fields
            .filter((field) => field.changed)
            .map((field) => {
              // A revision reads as the header draws the two releases: short.
              const revision = field.field === "source revision"
              return {
                key: field.field,
                name: sentence(field.field),
                change: "changed" as const,
                from: revision ? shortRevision(field.from) : field.from,
                to: revision ? shortRevision(field.to) : field.to,
              }
            }),
        },
        { title: "Variables", changes: listChanges(detail.variables, true) },
        { title: "Dependencies", changes: listChanges(detail.dependencies, false) },
        { title: "Checks", changes: listChanges(detail.checks, true) },
        {
          title: "Domains",
          changes: listChanges(detail.domains, true).map((change) => {
            const Glyph = /https/.test(change.to ?? change.from ?? "") ? LockClosed : Globe
            return {
              ...change,
              mark: <Glyph aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
            }
          }),
        },
      ]
    : []
  // Where each linked database stood when each release went live. A pair of
  // releases neither of which recorded one has no section to speak of, rather
  // than an "unchanged" one that would read as two equal points.
  const points = comparison?.dataPoints
  if (detail && points && (points.from.length > 0 || points.to.length > 0)) {
    sections.push({
      title: "Data point",
      changes: listChanges(dataPointChanges(points.from, points.to), false).map((change) => ({
        ...change,
        mark: <Database aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
      })),
    })
  }
  const changed = sections.filter((section) => section.changes.length > 0)
  const unchanged = sections.filter((section) => section.changes.length === 0)

  return (
    <Page>
      <PageContext back={back} title="What changed" />
      <section className="@container/comparison min-w-0 space-y-6" aria-label="What changed">
        <IdentityHeader
          fallback={ArrowLeftRight}
          label="About this comparison"
          title={
            <span
              title={`Release ${from ? `#${from.number}` : fromReleaseId} compared with release ${to ? `#${to.number}` : releaseId}`}
              className="numeric inline-flex min-w-0 items-center gap-2 @max-3xs/comparison:max-w-full @max-3xs/comparison:flex-wrap @max-3xs/comparison:gap-0.5"
            >
              <ReleaseName release={from} id={fromReleaseId} />
              <ArrowRight aria-hidden className="size-3.5 text-muted-foreground" />
              <span className="sr-only">compared with</span>
              <ReleaseName release={to} id={releaseId} />
            </span>
          }
          facts={
            <>
              <Fact>{project.data?.project.name ?? `Project ${projectId}`}</Fact>
              <Fact>
                {deployment?.environmentId === environmentId && deployment.environmentName
                  ? deployment.environmentName
                  : `Environment ${environmentId}`}
              </Fact>
            </>
          }
        />
        {unavailable ? (
          <EmptyNote>
            Comparison unavailable. One or both releases could not be found in this environment.
          </EmptyNote>
        ) : result.error ? (
          <ErrorState
            what="the comparison"
            error={result.error}
            onRetry={result.refresh}
            retryable
          />
        ) : !result.data ? (
          <LoadingRows />
        ) : (
          <div
            key={`${comparison?.fromReleaseId}:${comparison?.toReleaseId}`}
            className="animate-rise space-y-6"
          >
            <UpdateEvidence update={result.data.update} />
            {detail?.status !== "available" ? (
              <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-hint text-muted-foreground">
                <Status
                  tone="unknown"
                  label="Release detail unavailable"
                  className="whitespace-normal"
                />
                {detail?.reason ?? "These releases carry no readable runtime snapshot."}
              </p>
            ) : (
              <>
                {changed.map((section) => (
                  <ChangeSection key={section.title} {...section} />
                ))}
                {unchanged.length > 0 && (
                  <p className="text-hint text-muted-foreground">
                    {changed.length === 0 ? "Nothing changed: " : "Unchanged: "}
                    {unchanged.map((section) => section.title.toLowerCase()).join(", ")}
                  </p>
                )}
              </>
            )}
            <RetainedArtifacts artifacts={result.data.artifacts} />
          </div>
        )}
      </section>
    </Page>
  )
}

function listChanges(changes: ReleaseListChange[], mono: boolean): Change[] {
  // A secret's value is its digest, which the server marks with its
  // sensitivity; the row's tag already says it, once.
  const value = (text: string | undefined, secret?: boolean) =>
    secret ? text?.replace(/ · secret$/, "") : text
  return changes
    .filter((change) => change.change !== "unchanged")
    .map((change) => ({
      key: change.name,
      name: change.name,
      change: change.change,
      from: value(change.from, change.secret),
      to: value(change.to, change.secret),
      secret: change.secret,
      mono,
    }))
}

/** "#2 a12bc34": a release by the number every surface calls it, with its commit. */
function ReleaseName({ release, id }: { release?: DeploymentRelease; id: number }) {
  if (!release) return <span>release {id}</span>
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>#{release.number}</span>
      <span className="inline-flex empty:hidden @max-3xs/comparison:sr-only">
        <ReleaseRevision revision={release.sourceRevision} />
      </span>
    </span>
  )
}

function ChangeSection({ title, changes }: { title: string; changes: Change[] }) {
  return (
    <section className="min-w-0 space-y-1" aria-label={title}>
      <PanelHeader plain level={2} title={title} count={`${changes.length} changed`} />
      <ul className="divide-y divide-hairline">
        {changes.map((change) => (
          <ChangeRow key={change.key} change={change} />
        ))}
      </ul>
    </section>
  )
}

/** A change's letter in its git hue, as classes the theme registers. */
const GIT_TEXT: Partial<Record<GitTone, string>> = {
  added: "text-git-added",
  modified: "text-git-modified",
  deleted: "text-git-deleted",
}

function ChangeRow({ change }: { change: Change }) {
  const tone = CHANGE_TONE[change.change]
  return (
    <li className="min-w-0 space-y-1.5 py-2.5">
      <div className="flex min-w-0 items-center gap-2 @max-3xs/comparison:flex-wrap @max-3xs/comparison:gap-y-1">
        <span
          title={change.change}
          className={cn("w-3 shrink-0 font-id text-xs font-semibold", tone && GIT_TEXT[tone])}
        >
          {LETTER[change.change]}
        </span>
        {change.mark}
        <span
          className={cn(
            "min-w-0 flex-1 truncate @max-3xs/comparison:basis-1/2 @max-3xs/comparison:wrap-anywhere @max-3xs/comparison:whitespace-normal",
            change.mono ? "font-id text-body" : "text-body font-medium",
          )}
        >
          {change.name}
        </span>
        {change.secret && (
          <Tag icon={Key} className="@max-3xs/comparison:ml-5">
            digest only
          </Tag>
        )}
      </div>
      <p
        className="ml-5 rounded-sm px-1.5 py-0.5 font-mono text-hint wrap-anywhere"
        style={{ background: WASH[change.change] ?? "var(--surface-sunken)" }}
      >
        <Value
          value={change.from}
          className="text-git-deleted line-through decoration-git-deleted/50"
        />
        <span className="text-muted-foreground"> → </span>
        <Value value={change.to} className="text-git-added" />
      </p>
    </li>
  )
}

/** One side of a change; a side that did not exist says so in the page's own quiet. */
function Value({ value, className }: { value?: string; className: string }) {
  if (!value) return <span className="text-muted-foreground italic">none</span>
  return <span className={className}>{value}</span>
}

/**
 * Whether the image this release runs still matches its tag upstream, drawn as
 * the product the image is with its state beside it. A reading, so a row
 * rather than a fenced group.
 */
function UpdateEvidence({ update }: { update: ReleaseUpdateStatus }) {
  const status = update.state && UPDATE_STATUS[update.state]
  const reason =
    update.status !== "available" || !status
      ? update.reason || "Docker could not be asked whether a newer image exists."
      : update.reason ||
        (update.state === "unknown" && "The registry could not be asked about this tag.")
  return (
    <section aria-label="Upstream image" className="flex min-w-0 items-start gap-3">
      <ProductLogo id={update.reference ? imageProduct(update.reference) : undefined} size="sm" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 truncate font-id text-body @max-3xs/comparison:wrap-anywhere @max-3xs/comparison:whitespace-normal">
            {update.reference ?? "Upstream image"}
          </span>
          {update.status !== "available" || !status ? (
            <Status
              tone="unknown"
              label="Update status unavailable"
              className="whitespace-normal"
            />
          ) : (
            <Status tone={status.tone} label={status.label} className="whitespace-normal" />
          )}
        </div>
        {update.status === "available" && (update.localDigest || update.checkedAt) && (
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-hint text-muted-foreground">
            {update.localDigest && (
              <>
                local <span className="font-mono">{shortDigest(update.localDigest)}</span>
              </>
            )}
            {update.remoteDigest && update.remoteDigest !== update.localDigest && (
              <>
                {" → upstream "}
                <span className="font-mono">{shortDigest(update.remoteDigest)}</span>
              </>
            )}
            {update.checkedAt && ` · checked ${relativeTime(update.checkedAt)}`}
          </p>
        )}
        {reason && <p className="text-hint text-muted-foreground">{reason}</p>}
      </div>
    </section>
  )
}

function RetainedArtifacts({ artifacts }: { artifacts: ReleaseComparisonResponse["artifacts"] }) {
  return (
    <section className="min-w-0 space-y-1" aria-label="Retained artifacts">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 pb-2">
        <h2 className="text-title font-semibold">Retained artifacts</h2>
        <Button variant="ghost" size="xs" asChild>
          <Link href="/docker/images">
            Docker images <ArrowRight className="size-3" />
          </Link>
        </Button>
      </div>
      {artifacts.length === 0 ? (
        <p className="py-2 text-hint text-muted-foreground">This release recorded no artifacts.</p>
      ) : (
        <ul className="divide-y divide-hairline">
          {artifacts.map((artifact) => (
            <li
              key={`${artifact.kind}:${artifact.reference}:${artifact.digest}`}
              className="flex min-w-0 items-start gap-3 py-2.5"
            >
              <ProductLogo id={imageProduct(artifact.reference)} size="sm" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 truncate font-id text-body @max-3xs/comparison:wrap-anywhere @max-3xs/comparison:whitespace-normal">
                    {artifact.reference}
                  </span>
                  <Tag>{artifact.kind}</Tag>
                  <Status
                    tone={
                      artifact.state === "pruned"
                        ? "stopped"
                        : artifact.retained
                          ? "running"
                          : "warning"
                    }
                    label={
                      artifact.state === "pruned"
                        ? "removed"
                        : artifact.retained
                          ? "retained"
                          : "prunable"
                    }
                  />
                  {artifact.sizeBytes > 0 && (
                    <span className="numeric ml-auto text-hint text-muted-foreground">
                      {bytes(artifact.sizeBytes)}
                    </span>
                  )}
                </div>
                <p className="text-hint text-muted-foreground">
                  {artifact.reason}
                  {artifact.prunedAt && ` Removed ${relativeTime(artifact.prunedAt)}.`}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
