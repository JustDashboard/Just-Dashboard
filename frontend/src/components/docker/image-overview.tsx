"use client"

import { Explain } from "@/components/explain"
import Link from "next/link"
import { Globe } from "@/components/icons"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import type { ImageDetail, ImageUpdateStatus } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Detail, DetailList } from "@/components/detail-list"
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

import { Panel, PanelHeader } from "@/components/panel"
import { ProductGlyph, hasProductLogo, hostProduct } from "@/components/product-logo"
import { RankList } from "@/components/rank-list"
import { Section } from "@/components/section"
import { EmptyNote } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import {
  ROW_NAME,
  SECONDARY_COLUMN,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

/** The Overview's shape while the image is read, so the first block lands where it stands. */
export const OVERVIEW_WAITING = "flex flex-col gap-3 py-6 md:py-8"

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
      <Source
        detail={detail}
        state={state}
        update={update}
        pulling={pulling}
        checking={checking}
        onCheck={onCheck}
      />
      <Containers detail={detail} onRemove={onRemove} />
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
      <DetailList ruled labelWidth="fixed" size="body">
        <Detail label="Registry">
          <Origin detail={detail} tag={tag} origin={reading.origin} />
        </Detail>
        {(pulling || checking || reading.answer) && (
          <Detail label="Checked">
            {pulling ? (
              <TextShimmer>Pulling…</TextShimmer>
            ) : checking ? (
              <TextShimmer>Asking…</TextShimmer>
            ) : (
              reading.answer && (
                <span className="numeric" title={reading.answer.reason}>
                  <span
                    className={cn(
                      reading.answer.tone === "warning" && "text-warning",
                      reading.answer.tone === "success" && "text-success",
                      !reading.answer.tone && "text-muted-foreground",
                    )}
                  >
                    {reading.answer.words}
                  </span>
                  {reading.checkedAt && Date.parse(reading.checkedAt) > 0 && (
                    <span className="text-muted-foreground" title={timestamp(reading.checkedAt)}>
                      {" "}
                      · {relativeTime(reading.checkedAt)}
                    </span>
                  )}
                </span>
              )
            )}
          </Detail>
        )}
        {detail.movingTag && tag && (
          <Detail label={<Definition name="movingTag">Tag</Definition>}>
            <span className="font-mono">{splitReference(tag).tag ?? "latest"}</span>
            <span className="text-muted-foreground"> moves</span>
          </Detail>
        )}
        {version && (
          <Detail label="Version" mono>
            {version}
          </Detail>
        )}
      </DetailList>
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
    <span className="inline-flex min-w-0 items-center gap-2">
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
        {host && hasProductLogo(host) ? <ProductGlyph id={host} /> : <Globe />}
      </span>
      <span className="truncate">{registryName(tag ?? detail.ref)}</span>
      <span className="truncate font-mono text-muted-foreground">{repository}</span>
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
    <Panel
      // Framed: a table: the frame is the edge of its scroll (§2).
      framed
      data-slot="image-containers"
      aria-label="Containers made from it"
    >
      <PanelHeader
        title="Containers"
        count={`${runningCount(users)} of ${plural(users.length, "container")} running`}
      />
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Container</TableHead>
            <TableHead className={cn("w-[38%]", SECONDARY_COLUMN)}>Project</TableHead>
            <TableHead className="w-32 pr-5">State</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {users.map((user) => (
            <TableRow key={user.id}>
              <TableCell className="py-2.5 pl-5">
                <Link
                  {...ROW_NAME}
                  href={`/docker/containers/${encodeURIComponent(user.id)}`}
                  aria-label={`Open ${user.name}`}
                  className="block truncate rounded-sm font-mono font-medium focus-ring hover:underline"
                >
                  {user.name}
                </Link>
              </TableCell>
              <TableCell className={cn("py-2.5", SECONDARY_COLUMN)}>
                {user.stack ? (
                  <span className="flex min-w-0 items-baseline gap-1.5 font-mono">
                    <Link
                      href={`/docker/stacks/${encodeURIComponent(user.stack)}`}
                      className="truncate rounded-sm focus-ring hover:underline"
                    >
                      {user.stack}
                    </Link>
                    {user.service && user.service !== user.name && (
                      <span className="truncate text-muted-foreground">· {user.service}</span>
                    )}
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </TableCell>
              <TableCell className="py-2.5 pr-5">
                <Status state={user.state} label={user.state} truncate />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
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
      title="Largest layers"
      count={`${plural(read.sized, "layer")} · ${bytes(read.total)}`}
      actions={
        <Button size="xs" variant="outline" onClick={() => onStep()}>
          All layers
        </Button>
      }
    >
      <RankList
        className="mx-0"
        items={largest.map((step) => ({
          key: String(step.step),
          title: `Step ${step.step}: ${[step.verb, step.rest].filter(Boolean).join(" ")}`,
          label: (
            <>
              {step.verb && (
                <>
                  <span className="font-medium" style={{ color: verbHue(step.verb) }}>
                    {step.verb}
                  </span>{" "}
                </>
              )}
              {step.rest}
            </>
          ),
          value: bytes(step.size, step.size >= 1024 * 1024 ? 1 : 0),
          share: step.share,
          onClick: () => onStep(step.step),
        }))}
      />
    </Section>
  )
}
