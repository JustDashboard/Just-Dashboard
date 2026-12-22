"use client"

import { useState } from "react"
import { ChevronDown, ChevronRight } from "@/components/icons"
import type { VolumeDetail } from "@/lib/types"
import { timestamp } from "@/lib/format"
import { Section } from "@/components/section"
import { Detail, DetailList } from "@/components/detail-list"
import { CODE } from "@/components/code"
import { Well } from "@/components/panel"
import { Tag } from "@/components/tag"
import { YamlLines } from "@/components/docker/container-config-settings"
import { isAnonymous } from "@/components/docker/volumes"
import { mountWords } from "@/components/docker/volume-settings"

/** A volume's entry from its compose file as Settings shows it: cut, and masked unless revealed. */
export type VolumeCompose = {
  path: string
  start: number
  lines: string[]
  external: boolean
}

/**
 * A volume read as a settings page (D8's reading form), one narrow column:
 * the compose entry that declares it first, since that file is where it is
 * changed; where its data lives, in words, with only the facts that are not
 * Docker's own answer (a local driver and a local scope go unsaid); and its
 * own labels, with what Docker and Compose write for their own bookkeeping
 * folded into one line under them.
 *
 * Options and labels arrive masked as the reader chose (`maskPairs`).
 */
export function VolumeSettings({
  volume,
  compose,
  composeFailure,
  options,
  own,
  bookkeeping,
}: {
  volume: VolumeDetail
  composeFailure?: React.ReactNode
  compose?: VolumeCompose
  options: [string, string][]
  own: [string, string][]
  bookkeeping: [string, string][]
}) {
  const words = mountWords(volume.driver, Object.fromEntries(options))
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div
        data-slot="settings-column"
        className="settings-column flex flex-col gap-8 px-(--focus-inset) pt-6 pb-16"
      >
        {composeFailure}
        {compose && <ComposeVolume block={compose} />}

        <Section title="Storage">
          <DetailList ruled size="body" className="sm:grid-cols-[8rem_minmax(0,1fr)]">
            {/* The identity line shortens a hash nobody chose; here it is whole. */}
            {isAnonymous(volume) && (
              <Detail label="Name" mono className="break-all">
                {volume.name}
              </Detail>
            )}
            {volume.driver !== "local" && (
              <Detail label="Driver" mono className="break-all">
                {volume.driver}
              </Detail>
            )}
            {options.length > 0 && (
              <Detail label={words ? "Mounts" : "Options"}>
                <div className="flex min-w-0 flex-col gap-1">
                  {words && <span className="break-all">{words}</span>}
                  <Pairs label="Driver options" pairs={options} />
                </div>
              </Detail>
            )}
            {volume.mountpoint && (
              <Detail label="Path" mono className="break-all">
                {volume.mountpoint}
              </Detail>
            )}
            {volume.createdAt && (
              <Detail label="Created" className="numeric">
                {timestamp(volume.createdAt)}
              </Detail>
            )}
            {volume.scope === "global" && <Detail label="Scope">every node of the swarm</Detail>}
          </DetailList>
        </Section>

        {(own.length > 0 || bookkeeping.length > 0) && (
          <Section title="Labels" count={own.length > 0 && own.length}>
            {own.length > 0 && <Pairs label="Labels" pairs={own} />}
            {bookkeeping.length > 0 && <Bookkeeping pairs={bookkeeping} />}
          </Section>
        )}
      </div>
    </div>
  )
}

/** `name=value` lines in the code palette, as an option or a label is written. */
function Pairs({ label, pairs }: { label: string; pairs: [string, string][] }) {
  return (
    <ul
      aria-label={label}
      className="flex min-w-0 flex-col gap-0.5 font-mono text-xs leading-relaxed"
    >
      {pairs.map(([name, value]) => (
        <li key={name} className="break-all">
          <span className={CODE.key}>{name}</span>
          <span className={CODE.punct}>=</span>
          <span className={CODE.string}>{value}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * The labels Docker and Compose write for themselves, as one quiet line that
 * opens into them: the Compose block above says the same thing in the file's
 * own words.
 */
function Bookkeeping({ pairs }: { pairs: [string, string][] }) {
  const [opened, setOpened] = useState(false)
  const Chevron = opened ? ChevronDown : ChevronRight
  const compose = pairs.every(([name]) => name.startsWith("com.docker.compose."))
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <button
        type="button"
        aria-expanded={opened}
        onClick={() => setOpened((on) => !on)}
        className="-mx-2 flex h-9 min-w-0 items-center gap-2 rounded-md px-2 text-left text-hint text-muted-foreground focus-ring transition-colors hover:bg-row-hover hover:text-foreground pointer-coarse:h-11"
      >
        <Chevron aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium">
          {pairs.length} from {compose ? "Compose" : "Docker"}
        </span>
        <span className="hidden min-w-0 truncate font-mono text-faint sm:inline">
          {pairs.map(([name]) => name).join(" ")}
        </span>
      </button>
      {opened && <Pairs label={`From ${compose ? "Compose" : "Docker"}`} pairs={pairs} />}
    </div>
  )
}

/** The volume's own entry, at the file's line numbers, coloured as the code palette colours YAML. */
function ComposeVolume({ block }: { block: VolumeCompose }) {
  const name = block.path.split("/").at(-1) ?? block.path
  const end = block.start + block.lines.length - 1
  return (
    <Section
      title="Compose"
      count={
        <span className="flex items-center gap-2">
          {/* Compose only mounts it: it was made some other way, and outlives `down -v`. */}
          {block.external && <Tag>external</Tag>}
          <span className="max-w-44 truncate font-mono sm:max-w-96" title={block.path}>
            {name}:{block.start === end ? block.start : `${block.start}–${end}`}
          </span>
        </span>
      }
    >
      <Well aria-label={`The volume's entry in ${name}`} className="max-h-[28rem] p-0 py-3 pr-3">
        <YamlLines
          lines={block.lines}
          start={block.start}
          className="[&_[data-slot=code-gutter]]:pl-3"
        />
      </Well>
    </Section>
  )
}
