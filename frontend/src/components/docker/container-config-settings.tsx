"use client"

import { useMemo } from "react"
import type { ContainerDetail } from "@/lib/types"
import { relativeTime, timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Bone } from "@/components/bone"
import { ErrorState } from "@/components/state"
import { Section } from "@/components/section"
import { Detail } from "@/components/detail-list"
import { ShellWords } from "@/components/code"
import { Well } from "@/components/panel"
import { Definition } from "@/components/docker/explain"
import { restartWords } from "@/components/docker/container"
import { exitWords } from "@/components/docker/words"
import {
  CODE_GROUP,
  ComposeExcerptSection,
  ConfigurationFacts,
  ConfigurationGroup,
  LabelsButton,
} from "@/components/docker/docker-configuration"
import {
  readSettings,
  type SettingFact,
  type ServiceExcerpt,
} from "@/components/docker/container-settings"

/** The compose service's lines as the Settings view shows them: cut, and masked unless revealed. */
export type ComposeBlock = ServiceExcerpt & { path: string }

const TONE = { warning: "text-warning", danger: "text-destructive" } as const

/**
 * What the container runs with, read as a settings page (D8's reading form):
 * one narrow column, a section per concern, and in each only the facts that
 * are not Docker's own answer. For a compose container its service's block
 * comes first, since that file is what somebody edits to change any of it.
 *
 * The inspect document is the one source: Settings is it read, Docker inspect
 * is it whole, so the two can never disagree about the same field.
 */
export function ContainerSettings({
  detail,
  doc,
  compose,
  loadingFile,
  fileError,
  retryFile,
  actions,
}: {
  detail: ContainerDetail
  /** The inspect document, already masked as the reader chose. */
  doc: Record<string, unknown>
  /** The service's block from its compose file, when it can be read. */
  compose?: ComposeBlock
  loadingFile: boolean
  fileError?: Error
  retryFile: () => void
  /** Reveal and Edit actions placed on the opening section's title line. */
  actions?: React.ReactNode
}) {
  const read = useMemo(() => readSettings(doc, detail), [doc, detail])
  const running = detail.state === "running"
  const started = detail.startedAt && Date.parse(detail.startedAt) > 0 ? detail.startedAt : ""
  const hasComposeSection = Boolean(loadingFile || fileError || compose)

  return (
    <>
      {loadingFile && (
        // The bone is the file's name and lines. A phone's head goes to a second
        // line with them and Reveal, which waits for the file too.
        <Section title="Compose" count={<Bone className="w-36 max-sm:w-52" />} actions={actions}>
          {/* Reserve a typical service excerpt, allowing for wrapped lines
              on phones. The settings below it are already usable. */}
          <Well
            aria-busy="true"
            aria-label="Reading the Compose service"
            className={cn(CODE_GROUP, "px-5 py-4")}
          >
            <div className="flex h-[13lh] flex-col justify-around sm:h-[10lh]">
              {Array.from({ length: 10 }, (_, i) => (
                <Bone key={i} className={i % 3 === 0 ? "h-3 w-1/3" : "ml-4 h-3 w-2/3"} />
              ))}
            </div>
          </Well>
        </Section>
      )}
      {fileError && (
        <Section title="Compose" actions={actions}>
          <ErrorState retryable error={fileError} onRetry={retryFile} />
        </Section>
      )}
      {compose && (
        <ComposeExcerptSection
          path={compose.path}
          start={compose.start}
          lines={compose.lines}
          ariaLabel={`The ${detail.composeService ?? "service"} service in ${compose.path.split("/").at(-1) ?? compose.path}`}
          actions={actions}
        />
      )}

      <Section title="Runs" actions={!hasComposeSection ? actions : undefined}>
        <ConfigurationGroup>
          {read.command && (
            <Well className="my-3 max-h-40 wrap-anywhere whitespace-pre-wrap">
              <ShellWords command={read.command} />
            </Well>
          )}
          <ConfigurationFacts>
            {read.runs.map((fact) => (
              <Fact
                key={fact.label}
                fact={fact}
                label={
                  fact.label === "User" ? (
                    <Definition name="containerUser">User</Definition>
                  ) : undefined
                }
              />
            ))}
            <Detail label={<Definition name="restart">Restart</Definition>}>
              <span title={detail.restartPolicy || "no"}>{restartWords(detail.restartPolicy)}</span>
            </Detail>
            {detail.restartCount > 0 && (
              <Detail label="Restarts" className="numeric text-warning">
                {detail.restartCount}
              </Detail>
            )}
            {!running && (
              <Detail label={<Definition name="exitCode">Last exit</Definition>}>
                <span className={cn(detail.exitCode !== 0 && "text-destructive")}>
                  {exitWords(detail.exitCode)}
                </span>
              </Detail>
            )}
            <Detail label="Created" className="numeric">
              {timestamp(detail.createdAt)}
            </Detail>
            {!running && (
              <Detail label="Started" className="numeric">
                {started ? relativeTime(started) : "never"}
              </Detail>
            )}
          </ConfigurationFacts>
        </ConfigurationGroup>
      </Section>

      {read.health && (
        <Section title="Health check">
          <ConfigurationGroup className="gap-3 py-4">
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
          </ConfigurationGroup>
        </Section>
      )}

      <Facts title="Limits" facts={read.limits} />
      <Facts title="Network" facts={read.network} />
      <Facts title="Security" facts={read.security} />
      {read.logging && <Facts title="Logging" facts={[read.logging]} />}

      {read.labels.length > 0 && (
        <Section
          title="Labels"
          count={read.labels.length}
          actions={<LabelsButton labels={read.labels} />}
        >
          {null}
        </Section>
      )}
    </>
  )
}

function Fact({ fact, label }: { fact: SettingFact; label?: React.ReactNode }) {
  return (
    <Detail
      label={label ?? fact.label}
      mono={fact.mono}
      className={cn("wrap-anywhere", fact.tone && TONE[fact.tone])}
    >
      {fact.value}
    </Detail>
  )
}

function Facts({ title, facts }: { title: string; facts: SettingFact[] }) {
  if (facts.length === 0) return null
  return (
    <Section title={title}>
      <ConfigurationGroup>
        <ConfigurationFacts>
          {facts.map((fact) => (
            <Fact key={fact.label} fact={fact} />
          ))}
        </ConfigurationFacts>
      </ConfigurationGroup>
    </Section>
  )
}
