"use client"

import { useState } from "react"
import { ChevronDown, ChevronRight } from "@/components/icons"
import type { VolumeDetail } from "@/lib/types"
import { timestamp } from "@/lib/format"
import { CopyAction } from "@/components/copy"
import { Section } from "@/components/section"
import { Detail } from "@/components/detail-list"
import { CODE } from "@/components/code"
import {
  ComposeExcerptSection,
  ConfigurationFacts,
  ConfigurationGroup,
} from "@/components/docker/docker-configuration"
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
  actions,
}: {
  volume: VolumeDetail
  composeFailure?: React.ReactNode
  compose?: VolumeCompose
  options: [string, string][]
  own: [string, string][]
  bookkeeping: [string, string][]
  /** Reveal and Edit actions placed on the opening section's title line. */
  actions?: React.ReactNode
}) {
  const words = mountWords(volume.driver, Object.fromEntries(options))
  return (
    <>
      {composeFailure}
      {compose && (
        <ComposeExcerptSection
          path={compose.path}
          start={compose.start}
          lines={compose.lines}
          external={compose.external}
          ariaLabel={`The volume's entry in ${compose.path.split("/").at(-1) ?? compose.path}`}
          actions={actions}
        />
      )}

      <Section title="Storage" actions={!compose ? actions : undefined}>
        <ConfigurationGroup>
          <ConfigurationFacts long>
            {/* The identity line shortens a hash nobody chose; here it is whole. */}
            {isAnonymous(volume) && (
              <Detail
                label="Name"
                mono
                className="group wrap-anywhere"
                after={
                  <CopyAction
                    text={volume.name}
                    label="Copy volume name"
                    className="-my-1.5 shrink-0"
                    reveal
                  />
                }
              >
                {volume.name}
              </Detail>
            )}
            {volume.driver !== "local" && (
              <Detail label="Driver" mono className="wrap-anywhere">
                {volume.driver}
              </Detail>
            )}
            {options.length > 0 && (
              <Detail label={words ? "Mounts" : "Options"}>
                <div className="flex min-w-0 flex-col gap-1">
                  {words && <span className="wrap-anywhere">{words}</span>}
                  <Pairs label="Driver options" pairs={options} />
                </div>
              </Detail>
            )}
            {volume.mountpoint && (
              <Detail
                label="Path"
                mono
                className="group wrap-anywhere"
                after={
                  <CopyAction
                    text={volume.mountpoint}
                    label="Copy mount path"
                    className="-my-1.5 shrink-0"
                    reveal
                  />
                }
              >
                {volume.mountpoint}
              </Detail>
            )}
            {volume.createdAt && (
              <Detail label="Created" className="numeric">
                {timestamp(volume.createdAt)}
              </Detail>
            )}
            {volume.scope === "global" && <Detail label="Scope">every node of the swarm</Detail>}
          </ConfigurationFacts>
        </ConfigurationGroup>
      </Section>

      {(own.length > 0 || bookkeeping.length > 0) && (
        <Section title="Labels" count={own.length > 0 && own.length}>
          <ConfigurationGroup className="gap-2 py-3">
            {own.length > 0 && <Pairs label="Labels" pairs={own} />}
            {bookkeeping.length > 0 && <Bookkeeping pairs={bookkeeping} />}
          </ConfigurationGroup>
        </Section>
      )}
    </>
  )
}

/** `name=value` lines in the code palette, as an option or a label is written. */
function Pairs({ label, pairs }: { label: string; pairs: [string, string][] }) {
  return (
    <ul
      aria-label={label}
      className="flex min-w-0 flex-col gap-0.5 font-id text-xs leading-relaxed"
    >
      {pairs.map(([name, value]) => (
        <li key={name} className="wrap-anywhere">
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
        className="-mx-2 flex h-9 min-w-0 items-center gap-2 rounded-lg px-2 text-left text-hint text-muted-foreground focus-ring transition-colors hover:bg-row-hover hover:text-foreground pointer-coarse:h-11"
      >
        <Chevron aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium">
          {pairs.length} from {compose ? "Compose" : "Docker"}
        </span>
        <span className="hidden min-w-0 truncate font-id text-faint sm:inline">
          {pairs.map(([name]) => name).join(" ")}
        </span>
      </button>
      {opened && <Pairs label={`From ${compose ? "Compose" : "Docker"}`} pairs={pairs} />}
    </div>
  )
}
