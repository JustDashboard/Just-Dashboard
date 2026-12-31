"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { get } from "@/lib/api"
import type { DockerNetwork, NetworkDetail } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { EmptyNote, ErrorState } from "@/components/state"
import { Stale } from "@/components/stale"
import { LoadingRows } from "@/components/loading"
import { Section } from "@/components/section"
import { Detail } from "@/components/detail-list"
import { CopyAction } from "@/components/copy"
import { CODE } from "@/components/code"
import { NETWORK_INSPECT, maskNetworkInspect, type Json } from "@/components/docker/inspect"
import { maskComposeLines } from "@/components/docker/container-settings"
import { DockerInspectSection } from "@/components/docker/container-inspect-tab"
import {
  CONFIGURATION_COLUMN,
  CONFIGURATION_SCROLL,
  ComposeEditLink,
  ComposeExcerptSection,
  ConfigurationFacts,
  ConfigurationGroup,
  RevealCredentialsButton,
} from "@/components/docker/docker-configuration"
import { networkOwner } from "@/components/docker/networks"
import {
  networkExcerpt,
  readNetworkSettings,
  type NetworkFact,
} from "@/components/docker/network-settings"

/** The compose network's lines as Settings shows them: cut, and masked unless revealed. */
type ComposeBlock = { path: string; start: number; lines: string[] }

/**
 * A network's configuration: what it was made with read as a D8 settings page
 * saying only what is not Docker's default, and the Engine's whole inspect
 * document integrated at the foot as an expandable section — both from one
 * read of `GET /docker/networks/{id}/raw`.
 *
 * No top Settings / Inspect segmented switcher: Edit sits directly on the
 * opening section for Compose-owned networks, and `?tab=inspect` expands and
 * scrolls straight to Docker inspect while keeping credentials masked across
 * history navigation.
 */
export function NetworkConfigurationTab({
  network,
  detail,
  inspectOpen,
  onInspectChange,
}: {
  network: DockerNetwork
  /**
   * The page's inspect. Its re-read, after a member joins or leaves, reads
   * the raw document again so Docker inspect's Containers follows.
   */
  detail?: NetworkDetail
  inspectOpen: boolean
  onInspectChange: (open: boolean) => void
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  // Only a network a compose project made is edited in its file: a
  // deployment's, a database link's and the dashboard's own are reconciled
  // by whatever made them.
  const owner = networkOwner(network)
  const project = owner.kind === "compose" ? owner.project : undefined
  const composeName =
    network.owner?.composeNetwork ?? network.labels?.["com.docker.compose.network"]
  // History navigation can toggle inspect without clicking a button; mask
  // revealed credentials again whenever the URL state changes.
  const [settingsRevealed, setSettingsRevealed] = useState(false)
  const [inspectRevealed, setInspectRevealed] = useState(false)
  const [seenInspect, setSeenInspect] = useState(inspectOpen)
  if (seenInspect !== inspectOpen) {
    setSeenInspect(inspectOpen)
    setSettingsRevealed(false)
    setInspectRevealed(false)
  }

  const raw = usePoll(
    (signal) =>
      get<Record<string, unknown>>(
        `/docker/networks/${encodeURIComponent(network.id)}/raw`,
        undefined,
        signal,
      ),
    0,
    [network.id],
  )
  const { refresh } = raw
  const read = useRef(detail)
  useEffect(() => {
    if (read.current === detail) return
    read.current = detail
    refresh()
  }, [detail, refresh])
  // The network's block, read from the file the stack page edits, when its
  // project has one this dashboard can read.
  const file = usePoll(
    (signal) =>
      get<{ path: string; content: string }>(
        `/docker/stacks/${encodeURIComponent(project ?? "")}/config`,
        undefined,
        signal,
      ),
    0,
    [project],
    { enabled: Boolean(project && composeName) },
  )

  const masked = useMemo(() => (raw.data ? maskNetworkInspect(raw.data) : undefined), [raw.data])
  const settingsDoc = settingsRevealed ? raw.data : masked?.doc
  const inspectDoc = inspectRevealed ? raw.data : masked?.doc
  const excerpt = useMemo(() => {
    if (!file.data || !composeName) return undefined
    const cut = networkExcerpt(file.data.content, composeName, network.name)
    return cut && { ...cut, path: file.data.path, ...maskComposeLines(cut.lines) }
  }, [file.data, composeName, network.name])
  const compose: ComposeBlock | undefined = excerpt && {
    path: excerpt.path,
    start: excerpt.start,
    lines: settingsRevealed
      ? networkExcerpt(file.data!.content, composeName!, network.name)!.lines
      : excerpt.lines,
  }
  const settingsHidden = (excerpt?.masked ?? 0) + (masked?.settings ?? 0)

  const actions = (
    <>
      <RevealCredentialsButton
        hidden={settingsHidden}
        revealed={settingsRevealed}
        onToggle={() => setSettingsRevealed((on) => !on)}
      />
      {project && admin && <ComposeEditLink stack={project} />}
    </>
  )

  return (
    <div data-slot="network-configuration" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Stale
        form="strip"
        error={raw.data ? raw.error : undefined}
        subject="the network configuration"
        onRetry={raw.refresh}
      />
      {raw.error && !raw.data ? (
        <div className={CONFIGURATION_SCROLL}>
          <div className={CONFIGURATION_COLUMN}>
            <ErrorState error={raw.error} onRetry={raw.refresh} />
          </div>
        </div>
      ) : !settingsDoc ? (
        <div aria-busy className={CONFIGURATION_SCROLL}>
          <div className={CONFIGURATION_COLUMN}>
            <LoadingRows />
          </div>
        </div>
      ) : (
        <div className={CONFIGURATION_SCROLL}>
          <div data-slot="settings-column" className={CONFIGURATION_COLUMN}>
            <NetworkSettings
              doc={settingsDoc}
              compose={compose}
              project={project}
              actions={actions}
            />
            <DockerInspectSection
              scheme={NETWORK_INSPECT}
              open={inspectOpen}
              onOpenChange={(next) => {
                if (!next) setInspectRevealed(false)
                onInspectChange(next)
              }}
              scrollOnOpen={inspectOpen}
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
 * What the network was made with, read as a settings page (D8's reading
 * form): one narrow column with one label column down it, a section per
 * concern, and in each only what is not Docker's own answer. A compose
 * network's block comes first, since that file is where it is changed.
 * Created and the id are Docker inspect's; the head's `⋯` copies the id.
 */
function NetworkSettings({
  doc,
  compose,
  project,
  actions,
}: {
  /** The inspect document, already masked as the reader chose. */
  doc: Record<string, unknown>
  compose?: ComposeBlock
  project?: string
  /** Reveal and Edit actions placed on the first rendered section's header. */
  actions?: React.ReactNode
}) {
  const read = useMemo(() => readNetworkSettings(doc), [doc])
  const first = compose
    ? "compose"
    : read.addresses.length > 0
      ? "addresses"
      : read.behaviour.length > 0
        ? "behaviour"
        : read.options.length > 0
          ? "options"
          : read.labels.length > 0
            ? "labels"
            : "empty"
  const headActions = (name: typeof first) => (first === name ? actions : undefined)

  return (
    <>
      {compose && (
        <ComposeExcerptSection
          path={compose.path}
          start={compose.start}
          lines={compose.lines}
          ariaLabel={`The network in ${project ?? "the project"}'s ${compose.path.split("/").at(-1) ?? compose.path}`}
          actions={headActions("compose")}
        />
      )}
      <Facts
        title="Addresses"
        facts={read.addresses}
        copyLiterals
        actions={headActions("addresses")}
      />
      <Facts title="Behaviour" facts={read.behaviour} actions={headActions("behaviour")} />
      <Facts title="Driver options" facts={read.options} actions={headActions("options")} />
      {read.labels.length > 0 && (
        <Section title="Labels" count={read.labels.length} actions={headActions("labels")}>
          <ConfigurationGroup className="py-4">
            <ul aria-label="Labels" className="flex flex-col gap-1 font-id text-xs leading-relaxed">
              {read.labels.map(([name, value]) => (
                <li key={name} className="break-all">
                  <span className={CODE.key}>{name}</span>
                  <span className={CODE.punct}>=</span>
                  <span className={CODE.string}>{value}</span>
                </li>
              ))}
            </ul>
          </ConfigurationGroup>
        </Section>
      )}
      {first === "empty" && (
        <Section title="Settings" actions={actions}>
          <EmptyNote>Docker&rsquo;s defaults throughout.</EmptyNote>
        </Section>
      )}
    </>
  )
}

function Facts({
  title,
  facts,
  copyLiterals,
  actions,
}: {
  title: string
  facts: NetworkFact[]
  copyLiterals?: boolean
  actions?: React.ReactNode
}) {
  if (facts.length === 0) return null
  return (
    <Section title={title} actions={actions}>
      <ConfigurationGroup>
        <ConfigurationFacts>
          {facts.map((fact) => (
            <Detail
              key={fact.label}
              label={
                fact.rawLabel ? (
                  <span className="font-id text-xs break-all" title={fact.label}>
                    {fact.label}
                  </span>
                ) : (
                  fact.label
                )
              }
              mono={fact.mono}
              className="group wrap-anywhere"
              after={
                copyLiterals && fact.mono ? (
                  <CopyAction
                    text={fact.value}
                    label={`Copy ${fact.label}`}
                    className="-my-1.5 shrink-0"
                    reveal
                  />
                ) : undefined
              }
            >
              <span title={fact.hint}>{fact.value}</span>
            </Detail>
          ))}
        </ConfigurationFacts>
      </ConfigurationGroup>
    </Section>
  )
}
