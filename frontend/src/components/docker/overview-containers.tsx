"use client"

import { useMemo, useState } from "react"
import { Layers } from "@/components/icons"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { DashboardMark } from "@/components/logo"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogos, containerProduct } from "@/components/product-logo"
import { Status } from "@/components/status-dot"
import { EmptyState } from "@/components/state"
import { sameOrder } from "@/components/bar-reading-model"
import { bytes, percent, plural } from "@/lib/format"
import type { Container, ContainerStats } from "@/lib/types"
import { cn } from "@/lib/utils"
import { cores } from "@/components/procs/shared"
import { bucketTone, containerWord, type ContainerBucket } from "@/components/docker/containers"
import { Definition } from "@/components/docker/explain"
import { NAMED, cardDetail, containerOrder, containerTotals } from "@/components/docker/overview"
import { DASHBOARD_STACK } from "@/components/docker/stack-readings"

const TONE_TEXT: Record<string, string> = {
  danger: "text-destructive",
  warning: "text-warning",
  running: "text-success",
}

/**
 * The containers worth naming, as cards you open — the compose projects'
 * shape under them, so the overview reads as one list of things over another.
 *
 * What is failing comes first, in its tone with the word for how it fell over
 * (*Out of memory*, *Unhealthy*, *Crashed*), then the running by the memory
 * they hold, each with its state, how long it has been up, and what it is
 * using this second. The head says what all of them take together against
 * the machine, and leads to the table of every container.
 *
 * It took the place of a band of bars and the engine drawn as a picture: the
 * operator found the two "a bit too much" for a page that is opened to see
 * which containers are there and whether any are in trouble (30 Nov 2026).
 */
export function ContainerCards({
  containers,
  buckets,
  oomKilled,
  stats,
  read,
  hostCores,
  hostMemory,
}: {
  containers: Container[]
  /** Each container's reading, by id: the Containers page's, so the two agree. */
  buckets: Map<string, ContainerBucket>
  oomKilled: Set<string>
  stats: Record<string, ContainerStats>
  /** The containers have been read: until then the cards wait at their own size. */
  read: boolean
  hostCores: number
  hostMemory: number
}) {
  const rows = useMemo(
    () =>
      containers.map((container) => ({
        container,
        bucket: buckets.get(container.id) ?? "stopped",
      })),
    [containers, buckets],
  )
  const [held, setHeld] = useState<string[]>([])
  const order = containerOrder(rows, stats, held)
  const running = order.filter((id) => buckets.get(id) === "running")
  if (!sameOrder(running, held)) setHeld(running)

  const byId = new Map(containers.map((c) => [c.id, c]))
  const shown = order.slice(0, NAMED).map((id) => byId.get(id)!)
  const totals = containerTotals(containers, stats)

  return (
    <Panel plain aria-label="Containers">
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            Containers
            <Definition name="container" />
          </span>
        }
        count={
          read &&
          (totals.measured > 0 || totals.memory > 0) && (
            <span title="Summed over every running container. One core is 100%.">
              {hostCores > 0
                ? `${(totals.cpu / 100).toFixed(2)} of ${plural(hostCores, "core")}`
                : cores(totals.cpu)}
              {" · "}
              {hostMemory > 0
                ? `${bytes(totals.memory)} of ${bytes(hostMemory, 0)}`
                : bytes(totals.memory)}
            </span>
          )
        }
        link={{ href: "/docker/containers", label: "All containers" }}
      />
      <PanelBody flush>
        {!read ? (
          <ChoiceListSkeleton rows={NAMED} lines={2} className="pt-3" />
        ) : shown.length === 0 ? (
          <EmptyState
            icon={Layers}
            title="No containers"
            description="A compose project below that is brought up starts its containers here."
          />
        ) : (
          <ChoiceList aria-label="Containers" className="animate-rise pt-3">
            {shown.map((container) => (
              <ContainerCard
                key={container.id}
                container={container}
                bucket={buckets.get(container.id) ?? "stopped"}
                oomKilled={oomKilled.has(container.id)}
                stat={stats[container.id]}
              />
            ))}
          </ChoiceList>
        )}
      </PanelBody>
    </Panel>
  )
}

/**
 * One container: its product, its name over its image, its state over how
 * long, and its memory over its processor. On a phone the memory ends the
 * name's line and the state is the line under it, as a project's card does.
 */
function ContainerCard({
  container,
  bucket,
  oomKilled,
  stat,
}: {
  container: Container
  bucket: ContainerBucket
  oomKilled: boolean
  stat?: ContainerStats
}) {
  const tone = bucketTone(bucket)
  const word = containerWord(container, oomKilled)
  const detail = cardDetail(container, oomKilled)
  const running = container.state === "running"
  const limited = stat && (stat.memLimited || (container.memoryLimit ?? 0) > 0)
  const memory = running && stat ? bytes(stat.memUsage) : undefined
  const cpu =
    running && stat && stat.cpuReady !== false ? cores(stat.cpuPercent) : running ? "—" : undefined

  return (
    <ChoiceRow
      href={`/docker/containers/${encodeURIComponent(container.id)}`}
      verb={`Open ${container.name}`}
      workspaceItem={{ id: `container:${container.id}`, name: container.name }}
      // No arrow, at the operator's word: a card is plainly a press.
      arrow={false}
      leading={
        <span className="flex w-9 items-center">
          <ProductLogos
            ids={container.composeStack === DASHBOARD_STACK ? [] : [containerProduct(container)]}
            lead={container.composeStack === DASHBOARD_STACK ? <DashboardMark /> : undefined}
            ring="ring-choice-surface"
          />
        </span>
      }
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{container.name}</span>
          {memory && (
            <span className="numeric ml-auto shrink-0 pl-1 font-mono text-hint font-normal text-muted-foreground md:hidden">
              {memory}
            </span>
          )}
        </span>
      }
      description={
        <>
          <span className="numeric md:hidden">
            <span className={TONE_TEXT[tone]}>{word}</span>
            {detail && ` · ${detail}`}
          </span>
          <span className="font-mono max-md:hidden" title={container.image}>
            {container.image}
          </span>
        </>
      }
      trailing={
        <span className="flex items-center gap-4 max-md:hidden">
          <span className="w-36 min-w-0" data-container-state>
            {/* The word on a row of 20px and the line under it at 16, so the
                column is as tall as the name over its image and the card
                stands at its ghost's height. Inline, the word's line box
                took the strut's 24px and the card grew by four. */}
            <span className="flex h-5 items-center">
              <Status tone={tone} live={bucket === "running"} label={word} />
            </span>
            <span className="numeric block truncate text-hint leading-4 text-muted-foreground">
              {detail || " "}
            </span>
          </span>
          <span className="w-[4.5rem] text-right" data-container-usage>
            <span
              className={cn(
                "numeric block font-mono text-body",
                limited && stat.memPercent >= 85 && "text-warning",
              )}
              title={
                memory &&
                (limited
                  ? `${memory}, ${percent(stat.memPercent)} of its limit`
                  : `${memory}, no limit`)
              }
            >
              {memory ?? " "}
            </span>
            <span className="numeric block text-hint text-muted-foreground">{cpu ?? " "}</span>
          </span>
        </span>
      }
    />
  )
}
