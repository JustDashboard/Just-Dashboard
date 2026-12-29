"use client"

import { Explain } from "@/components/explain"
import { useMemo, useState } from "react"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import type { ImageDetail } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { CODE, ShellWords } from "@/components/code"
import { CopyValue } from "@/components/copy"
import { Detail, DetailList } from "@/components/detail-list"
import { LoadingRows } from "@/components/loading"
import { Well } from "@/components/panel"
import { Section } from "@/components/section"
import { ErrorState } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { EnvironmentSection } from "@/components/docker/container-env-tab"
import { DockerInspectSection } from "@/components/docker/container-inspect-tab"
import {
  CONFIGURATION_COLUMN,
  CONFIGURATION_SCROLL,
  RevealCredentialsButton,
} from "@/components/docker/docker-configuration"
import { Definition } from "@/components/docker/explain"
import { imageNames } from "@/components/docker/images"
import { imageLabels, readImageSettings } from "@/components/docker/image-page-model"
import { IMAGE_INSPECT, maskInspect, type Json } from "@/components/docker/inspect"

/**
 * An image's configuration: what a container made from it starts with, read
 * as a D8 settings page in one centred column, with the Engine's whole inspect
 * document integrated at the foot as an expandable section.
 *
 * Settings and Docker inspect share one read of `/raw` so they cannot
 * disagree, while keeping independent credential reveals so unmasking a
 * command or label does not unmask the full inspect document. An image is not
 * edited, so there is no Edit verb.
 */
export function ImageConfiguration({
  detail,
  initialInspectOpen = false,
}: {
  detail: ImageDetail
  /** Expand and scroll to Docker inspect when opened via `?tab=inspect`. */
  initialInspectOpen?: boolean
}) {
  const [settingsRevealed, setSettingsRevealed] = useState(false)
  const [inspectOpen, setInspectOpen] = useState(initialInspectOpen)
  const [inspectRevealed, setInspectRevealed] = useState(false)
  const raw = usePoll(
    (signal) =>
      get<Record<string, unknown>>(
        `/docker/images/${encodeURIComponent(detail.id)}/raw`,
        undefined,
        signal,
      ),
    0,
    [detail.id],
  )
  const masked = useMemo(() => (raw.data ? maskInspect(raw.data) : undefined), [raw.data])
  const settingsDoc = settingsRevealed ? raw.data : masked?.doc
  const inspectDoc = inspectRevealed ? raw.data : masked?.doc

  return (
    <div data-slot="image-configuration" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {raw.error ? (
        <div className={CONFIGURATION_SCROLL}>
          <div className={CONFIGURATION_COLUMN}>
            <ErrorState error={raw.error} onRetry={raw.refresh} />
          </div>
        </div>
      ) : !settingsDoc ? (
        <div className={CONFIGURATION_SCROLL}>
          <div className={CONFIGURATION_COLUMN}>
            <LoadingRows />
          </div>
        </div>
      ) : (
        <div className={CONFIGURATION_SCROLL}>
          <div
            data-slot="settings-column"
            className={`${CONFIGURATION_COLUMN} wrap-anywhere max-sm:[&_dl]:grid-cols-[6.5rem_minmax(0,1fr)]`}
          >
            <ImageSettingsView
              detail={detail}
              doc={settingsDoc}
              actions={
                <RevealCredentialsButton
                  hidden={masked?.settings ?? 0}
                  revealed={settingsRevealed}
                  onToggle={() => setSettingsRevealed((on) => !on)}
                />
              }
            />
            <DockerInspectSection
              scheme={IMAGE_INSPECT}
              open={inspectOpen}
              onOpenChange={(next) => {
                if (!next) setInspectRevealed(false)
                setInspectOpen(next)
              }}
              scrollOnOpen={initialInspectOpen}
              doc={inspectDoc as Record<string, Json>}
              hidden={masked?.masked ?? 0}
              revealed={inspectRevealed}
              onToggleReveal={() => setInspectRevealed((on) => !on)}
            />
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * The settings a container made from the image starts with, as one narrow
 * column of sections (D8's reading form), each only where it has something
 * to say: how it runs, its health check, its names, what its publisher wrote
 * on it, and its environment.
 */
function ImageSettingsView({
  detail,
  doc,
  actions,
}: {
  detail: ImageDetail
  doc: Record<string, unknown>
  actions?: React.ReactNode
}) {
  const read = useMemo(() => readImageSettings(doc), [doc])
  const labels = useMemo(() => imageLabels(read.labels), [read.labels])
  return (
    <>
      <Section title="Runs" actions={actions}>
        {read.command && (
          <Well aria-label="Command" className="max-h-40 wrap-anywhere whitespace-pre-wrap">
            <ShellWords command={read.command} />
          </Well>
        )}
        <DetailList
          ruled
          stackOnNarrow
          labelWidth="fixed"
          size="body"
          className="pointer-coarse:*:py-3"
        >
          <Detail
            label={
              <Definition name="containerUser" className="text-left pointer-coarse:min-w-11">
                User
              </Definition>
            }
            mono
          >
            {read.user}
          </Detail>
          {read.workingDir && (
            <Detail label={<Definition name="workingDir">Working dir</Definition>} mono>
              <span className="wrap-anywhere">{read.workingDir}</span>
            </Detail>
          )}
          {read.ports.length > 0 && (
            <Detail
              label={
                <Definition name="port" className="text-left pointer-coarse:min-w-11">
                  Ports
                </Definition>
              }
            >
              <TagRun values={read.ports} />
            </Detail>
          )}
          {read.volumes.length > 0 && (
            <Detail
              label={
                <span className="inline-flex items-center gap-1.5">
                  Volumes
                  <Explain label="What happens to these paths">
                    Without a volume mounted there, Docker creates an unnamed one: the data
                    survives, under a name nobody will recognise later.
                  </Explain>
                </span>
              }
            >
              <TagRun values={read.volumes} />
            </Detail>
          )}
          {read.stopSignal && (
            <Detail label="Stop signal" mono>
              {read.stopSignal}
            </Detail>
          )}
          {read.shell && (
            <Detail label="Shell" mono>
              {read.shell}
            </Detail>
          )}
          {read.onBuild.length > 0 && (
            <Detail label="On build" mono>
              <ul className="flex flex-col gap-1">
                {read.onBuild.map((line) => (
                  <li key={line} className="wrap-anywhere">
                    {line}
                  </li>
                ))}
              </ul>
            </Detail>
          )}
          {read.platform && (
            <Detail label="Platform" mono>
              {read.platform}
            </Detail>
          )}
          {detail.author && <Detail label="Author">{detail.author}</Detail>}
        </DetailList>
      </Section>

      {read.health && (
        <Section title={<Definition name="healthCheck">Health check</Definition>}>
          {read.health.disabled ? (
            <p className="text-body text-muted-foreground">Turned off</p>
          ) : (
            <>
              <Well className="max-h-28 wrap-anywhere whitespace-pre-wrap">
                <ShellWords command={read.health.command} />
              </Well>
              <p className="numeric text-body text-muted-foreground">{read.health.rhythm}</p>
            </>
          )}
        </Section>
      )}

      <Names detail={detail} />

      {(labels.oci.length > 0 || labels.rest.length > 0) && (
        <Section
          title="Labels"
          count={labels.oci.length + labels.rest.length}
          actions={
            labels.rest.length > 0 && (
              <LabelsButton labels={labels.rest} more={labels.oci.length > 0} />
            )
          }
        >
          {labels.oci.length > 0 && (
            <DetailList
              ruled
              stackOnNarrow
              labelWidth="fixed"
              size="body"
              className="pointer-coarse:*:py-3"
            >
              {labels.oci.map((fact) => (
                <Detail key={fact.key} label={fact.label}>
                  {fact.link ? (
                    // Links open where the reader is; Ctrl-click opens a tab.
                    <a href={fact.value} className="wrap-anywhere hover:underline">
                      {fact.value}
                    </a>
                  ) : (
                    <span className="wrap-anywhere">{fact.value}</span>
                  )}
                </Detail>
              ))}
            </DetailList>
          )}
        </Section>
      )}

      <EnvironmentSection
        env={detail.env}
        label="Set by the image"
        empty="The image sets no variables."
      />
    </>
  )
}

/**
 * How the image is named, and what kind of reference that is: its id to
 * quote, every tag, the digests that pin it, and beside the title the kind
 * of name it goes by with what follows from it on hover.
 */
function Names({ detail }: { detail: ImageDetail }) {
  const names = imageNames(detail)
  return (
    <Section
      title="Names"
      actions={<Kinds detail={detail} />}
      // The kinds are words with a hover each: they wrap under the title on a
      // phone rather than pushing it off its line.
      className="[&>[data-slot=panel-header]]:gap-y-1.5"
    >
      <DetailList
        ruled
        stackOnNarrow
        labelWidth="fixed"
        size="body"
        className="pointer-coarse:*:py-3"
      >
        <Detail label="ID">
          <CopyValue
            value={detail.id}
            label="Copy the image's id"
            className="pointer-coarse:pr-1 [&_code]:text-body"
          />
        </Detail>
        <Detail
          label={
            <Definition name="tag" className="text-left pointer-coarse:min-w-11">
              Tags
            </Definition>
          }
        >
          {names.length === 0 ? (
            <span className="text-muted-foreground">none</span>
          ) : (
            <ul className="flex flex-col gap-2">
              {names.map((name) => (
                <li key={name}>
                  <CopyValue
                    value={name}
                    label={`Copy tag ${name}`}
                    className="pointer-coarse:pr-1 [&_code]:text-body"
                  />
                </li>
              ))}
            </ul>
          )}
        </Detail>
        {detail.repoDigests.length > 0 && (
          <Detail
            label={
              <span className="inline-flex items-center gap-1.5">
                Digests
                <Explain label="What a digest is for">
                  Using one of these in place of the tag pins the reference: it then names one exact
                  image and cannot move.
                </Explain>
              </span>
            }
          >
            <ul className="flex flex-col gap-2">
              {detail.repoDigests.map((digest) => (
                <li key={digest}>
                  <CopyValue
                    value={digest}
                    label={`Copy digest ${digest}`}
                    className="pointer-coarse:pr-1 [&_code]:text-body"
                  />
                </li>
              ))}
            </ul>
          </Detail>
        )}
      </DetailList>
    </Section>
  )
}

/**
 * What kind of reference names the image, and what follows from it: a moving
 * tag can point elsewhere tomorrow, a digest cannot, a local build has no
 * registry copy, a dangling layer has no name at all.
 */
function Kinds({ detail }: { detail: ImageDetail }) {
  const kinds: { key: string; word: React.ReactNode; label: string; why: React.ReactNode }[] = []
  if (detail.dangling) {
    kinds.push({
      key: "untagged",
      word: <Tag>untagged</Tag>,
      label: "What untagged means",
      why: "Every tag this image had was taken by a rebuild or a pull, so nothing refers to it by name. It is reachable only by its id, and is what a cleanup removes first.",
    })
  }
  if (detail.kind === "digest") {
    kinds.push({
      key: "digest",
      word: <Tag tone="success">digest pinned</Tag>,
      label: "What digest pinned means",
      why: "It is named by its digest, which is one exact image and cannot move.",
    })
  }
  if (detail.movingTag) {
    kinds.push({
      key: "moving",
      word: <Tag tone="warning">moving tag</Tag>,
      label: "What a moving tag means",
      why: (
        <>
          <span className="font-mono">{detail.ref}</span> may resolve to another image in the
          future: two servers running the same tag can be running different software, and there is
          no version to roll back to.
          {detail.repoDigests.length > 0 &&
            " Pin by digest to make an update something you choose."}
        </>
      ),
    })
  }
  if (detail.localBuild && !detail.dangling) {
    kinds.push({
      key: "local",
      word: <Tag>built here</Tag>,
      label: "What built here means",
      why: "This copy was built on this server and never pushed, so no registry holds one to pull back. Deleting it means rebuilding from source.",
    })
  }
  if (kinds.length === 0) return null
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 pointer-coarse:pr-4">
      {kinds.map((kind) => (
        <span key={kind.key} className="inline-flex items-center gap-1.5">
          {kind.word}
          <Explain label={kind.label}>{kind.why}</Explain>
        </span>
      ))}
    </span>
  )
}

/** A short run of literals — ports, paths — each in its tag. */
function TagRun({ values }: { values: string[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {values.map((value) => (
        <Tag key={value} mono className="max-w-full text-xs wrap-anywhere whitespace-normal">
          {value}
        </Tag>
      ))}
    </span>
  )
}

/**
 * The labels that are not the publisher's facts, behind their count: an
 * image's build labels are rarely the question, and listing them would make
 * the section the page. "N more" under the facts, "Show" where there are
 * none (the section's count says how many). The name a screen reader hears
 * starts with the words drawn (axe: label-content-name-mismatch).
 */
function LabelsButton({ labels, more }: { labels: [string, string][]; more: boolean }) {
  const words = more ? `${labels.length} more` : "Show"
  return (
    <Popover phoneTitle="Labels">
      <PopoverTrigger asChild>
        <Button
          size="xs"
          variant="outline"
          aria-label={
            more
              ? `${labels.length} more ${labels.length === 1 ? "label" : "labels"}`
              : `Show ${plural(labels.length, "label")}`
          }
        >
          {words}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-96 w-[min(32rem,calc(100vw-2rem))] overflow-auto p-3"
      >
        <ul aria-label="Labels" className="flex flex-col gap-1 font-mono text-xs leading-relaxed">
          {labels.map(([name, value]) => (
            <li key={name} className="wrap-anywhere">
              <span className={CODE.key}>{name}</span>
              <span className={CODE.punct}>=</span>
              <span className={CODE.string}>{value}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
