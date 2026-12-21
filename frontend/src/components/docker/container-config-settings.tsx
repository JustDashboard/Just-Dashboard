"use client"

import { useMemo } from "react"
import type { ContainerDetail } from "@/lib/types"
import { relativeTime, timestamp } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Bone } from "@/components/bone"
import { ErrorState } from "@/components/state"
import { Section } from "@/components/section"
import { Detail, DetailList } from "@/components/detail-list"
import { CODE, CodeLines, ShellWords } from "@/components/code"
import { Well } from "@/components/panel"
import { Definition } from "@/components/docker/explain"
import { restartWords } from "@/components/docker/container"
import { exitWords } from "@/components/docker/words"
import {
  readSettings,
  yamlPieces,
  type SettingFact,
  type ServiceExcerpt,
} from "@/components/docker/container-settings"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

/** The compose service's lines as the Settings view shows them: cut, and masked unless revealed. */
export type ComposeBlock = ServiceExcerpt & { path: string }

const TONE = { warning: "text-warning", danger: "text-destructive" } as const
const PIECE = {
  key: CODE.key,
  punct: CODE.punct,
  value: CODE.string,
  comment: CODE.comment,
  plain: undefined,
} as const

/**
 * What the container runs with, read as a settings page (D8's reading form):
 * one narrow column, a section per concern, and in each only the facts that
 * are not Docker's own answer. For a compose container its service's block
 * comes first, since that file is what somebody edits to change any of it.
 *
 * The inspect document is the one source: Settings is it read, Inspect is it
 * whole, so the two can never disagree about the same field.
 */
export function ContainerSettings({
  detail,
  doc,
  compose,
  loadingFile,
  fileError,
  retryFile,
}: {
  detail: ContainerDetail
  /** The inspect document, already masked as the reader chose. */
  doc: Record<string, unknown>
  /** The service's block from its compose file, when it can be read. */
  compose?: ComposeBlock
  loadingFile: boolean
  fileError?: Error
  retryFile: () => void
}) {
  const read = useMemo(() => readSettings(doc, detail), [doc, detail])
  const running = detail.state === "running"
  const started = detail.startedAt && Date.parse(detail.startedAt) > 0 ? detail.startedAt : ""
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div
        data-slot="settings-column"
        className="flex w-full max-w-3xl min-w-0 flex-col gap-8 px-(--focus-inset) pt-6 pb-16"
      >
        {loadingFile && (
          <Section title="Compose">
            {/* Reserve a typical service excerpt, allowing for wrapped lines
                on phones. The settings below it are already usable. */}
            <Well aria-busy="true" aria-label="Reading the Compose service">
              <div className="flex h-[13lh] flex-col justify-around sm:h-[10lh]">
                {Array.from({ length: 10 }, (_, i) => (
                  <Bone key={i} className={i % 3 === 0 ? "h-3 w-1/3" : "ml-4 h-3 w-2/3"} />
                ))}
              </div>
            </Well>
          </Section>
        )}
        {fileError && (
          <Section title="Compose">
            <ErrorState retryable error={fileError} onRetry={retryFile} />
          </Section>
        )}
        {compose && <ComposeService block={compose} service={detail.composeService} />}

        <Section title="Runs">
          {read.command && (
            <Well className="max-h-40 break-all whitespace-pre-wrap">
              <ShellWords command={read.command} />
            </Well>
          )}
          <DetailList ruled labelWidth="fixed" size="body">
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
          </DetailList>
        </Section>

        {read.health && (
          <Section title="Health check">
            {read.health.disabled ? (
              <p className="text-body text-muted-foreground">Turned off</p>
            ) : (
              <>
                <Well className="max-h-28 break-all whitespace-pre-wrap">
                  <ShellWords command={read.health.command} />
                </Well>
                <p className="numeric text-body text-muted-foreground">{read.health.rhythm}</p>
              </>
            )}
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
      </div>
    </div>
  )
}

function Fact({ fact, label }: { fact: SettingFact; label?: React.ReactNode }) {
  return (
    <Detail
      label={label ?? fact.label}
      mono={fact.mono}
      className={cn("break-all", fact.tone && TONE[fact.tone])}
    >
      {fact.value}
    </Detail>
  )
}

function Facts({ title, facts }: { title: string; facts: SettingFact[] }) {
  if (facts.length === 0) return null
  return (
    <Section title={title}>
      <DetailList ruled labelWidth="fixed" size="body">
        {facts.map((fact) => (
          <Fact key={fact.label} fact={fact} />
        ))}
      </DetailList>
    </Section>
  )
}

/**
 * The labels fold behind their count: an image's dozen OCI labels are rarely
 * the question, and listing them would make the section the page.
 */
function LabelsButton({ labels }: { labels: [string, string][] }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="xs" variant="outline">
          Show
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-96 w-[min(32rem,calc(100vw-2rem))] overflow-auto p-3"
      >
        <ul aria-label="Labels" className="flex flex-col gap-1 font-mono text-xs leading-relaxed">
          {labels.map(([name, value]) => (
            <li key={name} className="break-all">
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

/** The service's own block, at the file's line numbers, coloured as the code palette colours YAML. */
function ComposeService({ block, service }: { block: ComposeBlock; service?: string }) {
  const name = block.path.split("/").at(-1) ?? block.path
  const end = block.start + block.lines.length - 1
  return (
    <Section
      title="Compose"
      count={
        <span className="font-mono" title={block.path}>
          {name}:{block.start}–{end}
        </span>
      }
    >
      <Well
        aria-label={`The ${service ?? "service"} service in ${name}`}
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

/** Compose lines in the code palette, numbered from `start`. */
export function YamlLines({
  lines,
  start,
  className,
}: {
  lines: string[]
  start?: number
  className?: string
}) {
  return (
    <CodeLines
      lines={lines}
      start={start}
      render={(line) =>
        yamlPieces(line).map((piece, index) => (
          <span key={index} className={PIECE[piece.kind]}>
            {piece.text}
          </span>
        ))
      }
      className={className}
    />
  )
}
