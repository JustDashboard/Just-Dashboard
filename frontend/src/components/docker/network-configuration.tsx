"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { Eye, EyeOff } from "@/components/icons"
import { get } from "@/lib/api"
import type { DockerNetwork, NetworkDetail } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { PaneHeader, Well } from "@/components/panel"
import { CONFIGURATION_HEADER } from "./detail-views"
import { EmptyNote, ErrorState } from "@/components/state"
import { Stale } from "@/components/stale"
import { LoadingRows } from "@/components/loading"
import { SearchInput } from "@/components/search-input"
import { Segments } from "@/components/segments"
import { Section } from "@/components/section"
import { Detail, DetailList } from "@/components/detail-list"
import { CopyAction } from "@/components/copy"
import { CODE } from "@/components/code"
import { Button } from "@/components/ui/button"
import { NETWORK_INSPECT, maskNetworkInspect, type Json } from "@/components/docker/inspect"
import { maskComposeLines } from "@/components/docker/container-settings"
import { YamlLines } from "@/components/docker/container-config-settings"
import { InspectView } from "@/components/docker/container-inspect-tab"
import { networkOwner } from "@/components/docker/networks"
import {
  networkExcerpt,
  readNetworkSettings,
  type NetworkFact,
} from "@/components/docker/network-settings"

export type NetworkConfigurationView = "settings" | "inspect"

/** The compose network's lines as Settings shows them: cut, and masked unless revealed. */
type ComposeBlock = { path: string; start: number; lines: string[] }

/**
 * A network's configuration, one tab: what it was made with read as
 * settings, and the Engine's whole inspect document, both from one read of
 * `GET /docker/networks/{id}/raw`.
 *
 * It replaced four framed lists that restated Docker's defaults (a gateway,
 * "reaches the internet: yes", MTU 1500) beside raw option keys. It is built
 * as a container's Configuration is: a strip with the view, the filter on
 * Inspect, Reveal where something looks like a credential, and the tab's one
 * verb at its end — Edit, the stack's compose file, for a network a compose
 * project made, to an administrator. Docker has no network update, so there
 * is no other Edit: a network is changed by making it again.
 *
 * It is a workbench box (`flex min-h-0 flex-1 flex-col`, no frame): the page
 * gives it the space left by the resource header and view controls, and
 * each view owns its scrolling.
 */
export function NetworkConfigurationTab({
  network,
  detail,
  view,
  onViewChange,
}: {
  network: DockerNetwork
  /**
   * The page's inspect. Its re-read, after a member joins or leaves, reads
   * the raw document again so Inspect's Containers follows.
   */
  detail?: NetworkDetail
  view: NetworkConfigurationView
  onViewChange: (view: NetworkConfigurationView) => void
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
  // History navigation can change the view without pressing a segment.
  const [revealedIn, setRevealedIn] = useState<NetworkConfigurationView>()
  const revealed = revealedIn === view
  if (revealedIn && !revealed) setRevealedIn(undefined)
  const [query, setQuery] = useState("")
  const [section, setSection] = useState<string>()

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
  const doc = revealed ? raw.data : masked?.doc
  const excerpt = useMemo(() => {
    if (!file.data || !composeName) return undefined
    const cut = networkExcerpt(file.data.content, composeName, network.name)
    return cut && { ...cut, path: file.data.path, ...maskComposeLines(cut.lines) }
  }, [file.data, composeName, network.name])
  const compose: ComposeBlock | undefined = excerpt && {
    path: excerpt.path,
    start: excerpt.start,
    lines: revealed
      ? networkExcerpt(file.data!.content, composeName!, network.name)!.lines
      : excerpt.lines,
  }
  const hidden =
    view === "inspect" ? (masked?.masked ?? 0) : (excerpt?.masked ?? 0) + (masked?.settings ?? 0)

  return (
    <div data-slot="network-configuration" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneHeader className={CONFIGURATION_HEADER}>
        <Segments<NetworkConfigurationView>
          size="inline"
          label="Configuration view"
          value={view}
          options={[
            { value: "settings", label: "Settings" },
            { value: "inspect", label: "Inspect" },
          ]}
          onChange={onViewChange}
        />
        {view === "inspect" && (
          <SearchInput
            dense
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter fields and values"
            aria-label="Filter the inspect document"
            containerClassName="max-sm:order-last max-sm:basis-full sm:w-60"
          />
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {hidden > 0 && (
            <Button
              size="xs"
              variant="ghost"
              title={
                revealed
                  ? "Hide the values that look like credentials"
                  : `${hidden} ${hidden === 1 ? "value looks" : "values look"} like a credential`
              }
              onClick={() => setRevealedIn(revealed ? undefined : view)}
            >
              {revealed ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
              {revealed ? "Hide" : `Reveal ${hidden}`}
            </Button>
          )}
          {project && admin && (
            <Button size="xs" variant="outline" asChild>
              <Link
                href={`/docker/stacks/${encodeURIComponent(project)}?tab=compose`}
                aria-label={`Edit ${project}'s compose file`}
              >
                Edit
              </Link>
            </Button>
          )}
        </span>
      </PaneHeader>

      <Stale
        form="strip"
        error={raw.data ? raw.error : undefined}
        subject="the network configuration"
        onRetry={raw.refresh}
      />
      {raw.error && !raw.data ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-(--focus-inset) py-6">
          <ErrorState error={raw.error} onRetry={raw.refresh} />
        </div>
      ) : !doc ? (
        <div aria-busy className="min-h-0 flex-1 overflow-hidden px-(--focus-inset) pt-6">
          <div className="settings-column">
            <LoadingRows />
          </div>
        </div>
      ) : view === "inspect" ? (
        <InspectView
          scheme={NETWORK_INSPECT}
          doc={doc as Record<string, Json>}
          query={query}
          current={section}
          onPick={setSection}
          masked={!revealed && (masked?.masked ?? 0) > 0}
        />
      ) : (
        <NetworkSettings doc={doc} compose={compose} project={project} />
      )}
    </div>
  )
}

/**
 * What the network was made with, read as a settings page (D8's reading
 * form): one narrow column with one label column down it, a section per
 * concern, and in each only what is not Docker's own answer. A compose
 * network's block comes first, since that file is where it is changed.
 * Created and the id are Inspect's; the head's `⋯` copies the id.
 */
function NetworkSettings({
  doc,
  compose,
  project,
}: {
  /** The inspect document, already masked as the reader chose. */
  doc: Record<string, unknown>
  compose?: ComposeBlock
  project?: string
}) {
  const read = useMemo(() => readNetworkSettings(doc), [doc])
  const said =
    compose ||
    read.addresses.length + read.behaviour.length + read.options.length + read.labels.length > 0
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-(--focus-inset)">
      <div data-slot="settings-column" className="settings-column flex flex-col gap-8 pt-6 pb-16">
        {compose && <ComposeNetwork block={compose} project={project} />}
        <Facts title="Addresses" facts={read.addresses} copyLiterals />
        <Facts title="Behaviour" facts={read.behaviour} />
        <Facts title="Driver options" facts={read.options} />
        {read.labels.length > 0 && (
          <Section title="Labels" count={read.labels.length}>
            <ul
              aria-label="Labels"
              className="flex flex-col gap-1 font-mono text-xs leading-relaxed"
            >
              {read.labels.map(([name, value]) => (
                <li key={name} className="break-all">
                  <span className={CODE.key}>{name}</span>
                  <span className={CODE.punct}>=</span>
                  <span className={CODE.string}>{value}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {!said && <EmptyNote>Docker&rsquo;s defaults throughout.</EmptyNote>}
      </div>
    </div>
  )
}

function Facts({
  title,
  facts,
  copyLiterals,
}: {
  title: string
  facts: NetworkFact[]
  copyLiterals?: boolean
}) {
  if (facts.length === 0) return null
  return (
    <Section title={title} className="gap-1">
      <DetailList ruled labelWidth="fixed" size="body">
        {facts.map((fact) => (
          <Detail
            key={fact.label}
            label={
              fact.rawLabel ? (
                <span className="font-mono text-xs break-all" title={fact.label}>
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
      </DetailList>
    </Section>
  )
}

/** The network's own block, at the file's line numbers, coloured as the code palette colours YAML. */
function ComposeNetwork({ block, project }: { block: ComposeBlock; project?: string }) {
  const name = block.path.split("/").at(-1) ?? block.path
  const end = block.start + block.lines.length - 1
  return (
    <Section
      title="Compose"
      count={
        <span className="font-mono wrap-anywhere" title={block.path}>
          {name}:{block.start}–{end}
        </span>
      }
    >
      <Well
        aria-label={`The network in ${project ?? "the project"}'s ${name}`}
        className="max-h-[28rem] p-0 py-3 pr-3"
      >
        <YamlLines
          lines={block.lines}
          start={block.start}
          className="[&_[data-slot=code-gutter]]:pl-3"
        />
      </Well>
    </Section>
  )
}
