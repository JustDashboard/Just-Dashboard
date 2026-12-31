"use client"

import { Explain } from "@/components/explain"
import Link from "@/components/link"
import { Globe } from "@/components/icons"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import type { ImageDetail, ImageUpdateStatus } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Detail, DetailList } from "@/components/detail-list"
import { ConfigurationGroup } from "@/components/docker/docker-configuration"
import { Definition } from "@/components/docker/explain"
import {
  imageVersion,
  primaryTag,
  registryName,
  splitReference,
  type Freshness,
} from "@/components/docker/images"
import { MASK } from "@/components/docker/inspect"
import {
  largestSteps,
  maskSteps,
  readSteps,
  runningCount,
  sourceReading,
  verbHue,
} from "@/components/docker/image-page-model"

import { ProductGlyph, hasProductLogo, hostProduct } from "@/components/product-logo"
import { RankList } from "@/components/rank-list"
import { Section } from "@/components/section"
import { EmptyNote } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import {
  ROW_NAME,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

/**
 * What an image is, read top down in the order it is asked about: where it
 * comes from and whether a newer copy waits there, who runs it (which is
 * what decides whether it can go), and where its size went.
 *
 * It opened on a wiring picture until 0.9.22 — the registry on the left, the
 * image in the middle, its containers on the right — and the operator had
 * pictures taken off every page ("don't use them anywhere"). Each fact the
 * picture drew is said where it is read: the registry and its answer in
 * words, the containers as a table, the layers as the few that hold most of
 * it, with the rest a press away in Layers.
 */
export function ImageOverview({
  detail,
  state,
  update,
  pulling,
  checking,
  onCheck,
  onRemove,
  onStep,
}: {
  detail: ImageDetail
  state: Freshness
  update?: ImageUpdateStatus
  /** Its tag is being pulled right now. */
  pulling: boolean
  /** The registry is being asked right now. */
  checking: boolean
  /** Asks the registry about this image's names again. */
  onCheck: () => void
  /** Removes the image, for an account that may and while nothing uses it. */
  onRemove?: () => void
  /** Opens Layers on a step, or on the list when none is named. */
  onStep: (step?: number) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-10">
      <div className="grid min-w-0 items-start gap-8 @4xl/reading:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Source
          detail={detail}
          state={state}
          update={update}
          pulling={pulling}
          checking={checking}
          onCheck={onCheck}
        />
        <Containers detail={detail} onRemove={onRemove} />
      </div>
      <Largest detail={detail} onStep={onStep} />
    </div>
  )
}

/**
 * Where the image comes from and what that place says about it: the registry
 * and its answer with when it was asked, the tag's kind where it moves, and
 * the version its publisher stamped on it.
 */
function Source({
  detail,
  state,
  update,
  pulling,
  checking,
  onCheck,
}: {
  detail: ImageDetail
  state: Freshness
  update?: ImageUpdateStatus
  pulling: boolean
  checking: boolean
  onCheck: () => void
}) {
  const tag = primaryTag(detail)
  const reading = sourceReading(detail, state, update)
  const checkedAt =
    reading.checkedAt && Date.parse(reading.checkedAt) > 0 ? reading.checkedAt : undefined
  const version = imageVersion(detail)
  return (
    <Section
      title="Source"
      actions={
        reading.checkable && (
          <Button
            size="xs"
            variant="outline"
            onClick={onCheck}
            disabled={checking || pulling}
            // The visible word starts the name (axe: label-content-name-mismatch).
            aria-label={`Check ${registryName(tag ?? "")} again`}
          >
            Check
          </Button>
        )
      }
    >
      <ConfigurationGroup>
        <DetailList
          ruled
          stackOnNarrow
          labelWidth="fixed"
          size="body"
          className="grid-cols-[6rem_minmax(0,1fr)] wrap-anywhere"
        >
          <Detail label="Registry">
            <Origin detail={detail} tag={tag} origin={reading.origin} />
          </Detail>
          {(pulling || checking || reading.answer || checkedAt) && (
            <Detail label="Checked">
              {pulling ? (
                <TextShimmer>Pulling…</TextShimmer>
              ) : checking ? (
                <TextShimmer>Asking…</TextShimmer>
              ) : (
                <span className="numeric text-muted-foreground">
                  {reading.answer && (
                    <span
                      className={cn(reading.answer.tone === "success" && "text-success")}
                      title={reading.answer.reason}
                    >
                      {reading.answer.words}
                    </span>
                  )}
                  {checkedAt && (
                    <>
                      {reading.answer && " · "}
                      <time dateTime={checkedAt} title={timestamp(checkedAt)}>
                        {relativeTime(checkedAt)}
                      </time>
                    </>
                  )}
                </span>
              )}
            </Detail>
          )}
          {detail.movingTag && tag && (
            <Detail
              label={
                <Definition name="movingTag" className="text-left pointer-coarse:min-w-11">
                  Tag
                </Definition>
              }
            >
              <span className="font-id">{splitReference(tag).tag ?? "latest"}</span>
              <span className="text-muted-foreground"> moves</span>
            </Detail>
          )}
          {version && (
            <Detail label="Version" mono>
              {version}
            </Detail>
          )}
        </DetailList>
      </ConfigurationGroup>
    </Section>
  )
}

/** The registry as its mark and name, this server for a local build, or why there is no name. */
function Origin({
  detail,
  tag,
  origin,
}: {
  detail: ImageDetail
  tag?: string
  origin: "registry" | "here" | "nameless"
}) {
  if (origin === "nameless") {
    return (
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        None: a rebuild or a pull took its name
        <Explain label="What an untagged image is">
          Every tag this image had moved to a newer one, so nothing refers to it by name. It is
          reached only by its id, and a cleanup removes it first.
        </Explain>
      </span>
    )
  }
  if (origin === "here") {
    return (
      <span className="inline-flex items-center gap-1.5">
        None: built on this server
        <Explain label="What built here means">
          No registry holds a copy to pull back, so removing it means building it again from its
          source.
        </Explain>
      </span>
    )
  }
  const { registry, repository } = splitReference(tag ?? detail.ref)
  const host = registry ? hostProduct(registry) : "docker"
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
        {host && hasProductLogo(host) ? <ProductGlyph id={host} /> : <Globe />}
      </span>
      <span>{registryName(tag ?? detail.ref)}</span>
      <span className="font-id text-muted-foreground">{repository}</span>
    </span>
  )
}

/**
 * The containers made from the image, running or not, as a table read down
 * its columns: each a way to its page, its project and service, its state.
 * Nothing made from it is said in one line, with the step that follows.
 */
function Containers({ detail, onRemove }: { detail: ImageDetail; onRemove?: () => void }) {
  const users = detail.usedBy
  if (users.length === 0) {
    return (
      <Section
        title="Containers"
        actions={
          onRemove && (
            <Button size="xs" variant="outline" onClick={onRemove}>
              Remove
            </Button>
          )
        }
      >
        <EmptyNote data-slot="image-unused">
          Nothing uses it. Removing it frees up to {bytes(detail.size)}.
        </EmptyNote>
      </Section>
    )
  }
  return (
    <Section
      grouped
      label="Containers made from it"
      slot="image-containers"
      title="Containers"
      count={`${runningCount(users)} of ${plural(users.length, "container")} running`}
    >
      {/* The state can take most of the table at large type. Keep both links in reach. */}
      <Table className="table-fixed @max-3xs/reading:block" containerClassName="@container/reading">
        <TableHeader className="@max-3xs/reading:sr-only">
          <TableRow>
            <TableHead className="pl-5">Container</TableHead>
            <TableHead className="w-[34%] px-1 sm:px-3">Project</TableHead>
            <TableHead className="w-24 px-2 sm:w-28 sm:pr-4">State</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="@max-3xs/reading:block">
          {users.map((user) => (
            <TableRow
              key={user.id}
              className="@max-3xs/reading:grid @max-3xs/reading:grid-cols-main-end @max-3xs/reading:items-center @max-3xs/reading:gap-x-2 @max-3xs/reading:px-5 @max-3xs/reading:py-1 @max-3xs/reading:[&>td]:min-w-0 @max-3xs/reading:[&>td]:p-0"
            >
              <TableCell className="py-0 pr-2 pl-5 @max-3xs/reading:col-span-full">
                <Link
                  {...ROW_NAME}
                  href={`/docker/containers/${encodeURIComponent(user.id)}`}
                  aria-label={`Open ${user.name}`}
                  title={user.name}
                  className="block truncate rounded-sm font-id leading-10 font-medium focus-ring hover:underline pointer-coarse:leading-11"
                >
                  {user.name}
                </Link>
              </TableCell>
              <TableCell className="px-1 py-0 sm:px-3">
                {user.stack ? (
                  <span className="flex min-w-0 items-baseline gap-1.5 font-id @max-3xs/reading:flex-col @max-3xs/reading:gap-0">
                    <span
                      aria-hidden
                      className="hidden font-sans text-hint text-muted-foreground @max-3xs/reading:block"
                    >
                      Project
                    </span>
                    <Link
                      href={`/docker/stacks/${encodeURIComponent(user.stack)}`}
                      title={user.stack}
                      className="truncate rounded-sm leading-10 focus-ring hover:underline @max-3xs/reading:w-full @max-3xs/reading:leading-6! pointer-coarse:min-w-11 pointer-coarse:leading-11 @max-3xs/reading:pointer-coarse:min-w-0"
                    >
                      {user.stack}
                    </Link>
                    {user.service && user.service !== user.name && (
                      <span className="truncate text-muted-foreground max-sm:hidden">
                        · {user.service}
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </TableCell>
              <TableCell className="px-2 py-0 sm:pr-4">
                <Status state={user.state} label={user.state} truncate />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  )
}

/**
 * Where the size went: the few layers that hold most of it, each its
 * instruction on one line with what it adds and its share, opening that step
 * in Layers. A history Docker could not read, or one with no layer that holds
 * bytes, leaves the section out: Layers says why.
 */
function Largest({ detail, onStep }: { detail: ImageDetail; onStep: (step?: number) => void }) {
  const read = readSteps(detail.layers)
  // Masked as Layers masks them; the reveal is there, a press away.
  const largest = largestSteps(maskSteps(read.steps, MASK).steps)
  if (largest.length === 0) return null
  return (
    <Section
      grouped
      title="Largest layers"
      count={`${plural(read.sized, "layer")} · ${bytes(read.total)}`}
      actions={
        <Button size="xs" variant="outline" onClick={() => onStep()}>
          All layers
        </Button>
      }
    >
      <RankList
        className="mx-0 px-3 py-2"
        items={largest.map((step) => ({
          key: String(step.step),
          title: `Step ${step.step}: ${[step.verb, step.rest].filter(Boolean).join(" ")}`,
          label: (
            <span className="font-mono">
              <span className="text-faint">{step.step} </span>
              {step.verb && (
                <>
                  <span className="font-medium" style={{ color: verbHue(step.verb) }}>
                    {step.verb}
                  </span>{" "}
                </>
              )}
              {step.rest}
            </span>
          ),
          value: bytes(step.size, step.size >= 1024 * 1024 ? 1 : 0),
          share: step.share,
          onClick: () => onStep(step.step),
        }))}
      />
    </Section>
  )
}
