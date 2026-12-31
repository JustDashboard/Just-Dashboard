"use client"

import Link from "@/components/link"
import { plural } from "@/lib/format"
import { Eye, EyeOff } from "@/components/icons"
import { DETAIL_SCROLL } from "@/components/detail-frame"
import { PAGE_FOOT } from "@/components/page"
import { Section } from "@/components/section"
import { DetailList } from "@/components/detail-list"
import { Panel, Well } from "@/components/panel"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { CODE, CodeLines } from "@/components/code"
import { cn } from "@/lib/utils"
import { yamlPieces } from "@/components/docker/container-settings"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * Scroll container for a Docker resource's Configuration view: keeps the
 * centred settings column aligned with the page views on desktop, while
 * allowing framed blocks (such as Docker inspect) to bleed cleanly on phones.
 */
export const CONFIGURATION_SCROLL = `${DETAIL_SCROLL} sm:[--bleed:0px]`

/** Centred D8 reading column inside a Docker resource's Configuration view. */
export const CONFIGURATION_COLUMN = `settings-column flex flex-col gap-8 px-(--focus-inset) ${PAGE_FOOT}`

/** What a section of the column says, as one group under its head. */
export function ConfigurationGroup({ className, ...props }: React.ComponentProps<typeof Panel>) {
  return <Panel framed className={cn("px-5 py-2", className)} {...props} />
}

/**
 * A group's facts, the labels in one column so that every section's values
 * start on the same line. A value with a copy button beside it wraps: this is
 * where a long one is read whole. `long` is for hashes and paths: on a phone
 * each stands under its label at the group's whole width, where the column
 * beside the labels would break one over six lines.
 */
export function ConfigurationFacts({
  long,
  ...props
}: Omit<React.ComponentProps<typeof DetailList>, "className"> & { long?: boolean }) {
  return (
    <DetailList
      ruled
      stackOnNarrow
      size="body"
      className={cn(
        "grid-cols-[minmax(0,9rem)_minmax(0,1fr)] max-sm:grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] pointer-coarse:*:py-3 [&>dd>.truncate]:whitespace-normal",
        long &&
          "max-sm:*:col-span-full max-sm:[&>dd]:border-t-0 max-sm:[&>dd]:pt-0 max-sm:[&>dt]:pb-1",
      )}
      {...props}
    />
  )
}

/** Lines of a file as a group of their own: the ground is the group's and the numbers start at its inset. */
export const CODE_GROUP = "rounded-group bg-card"

/**
 * Toggles masked credentials on a configuration section or inspect document.
 * Hidden when nothing is masked and nothing is revealed, so read-only views
 * where the server already withheld values draw no dead control.
 */
export function RevealCredentialsButton({
  hidden,
  revealed,
  onToggle,
  className,
}: {
  hidden: number
  revealed: boolean
  onToggle: () => void
  className?: string
}) {
  if (hidden <= 0 && !revealed) return null
  return (
    <Button
      size="xs"
      variant="ghost"
      className={className}
      aria-pressed={revealed}
      title={
        revealed
          ? "Hide the values that look like credentials"
          : `${hidden} ${hidden === 1 ? "value looks" : "values look"} like a credential`
      }
      onClick={onToggle}
    >
      {revealed ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
      {revealed ? "Hide" : `Reveal ${hidden}`}
    </Button>
  )
}

/** Opens the Compose file that declares a container, volume or network. */
export function ComposeEditLink({ stack }: { stack: string }) {
  return (
    <Button size="xs" variant="outline" asChild>
      <Link
        href={`/docker/stacks/${encodeURIComponent(stack)}?tab=compose`}
        aria-label={`Edit ${stack}'s compose file`}
      >
        Edit
      </Link>
    </Button>
  )
}

/**
 * A resource's own block from its Compose file, numbered from the file's
 * lines and coloured with the code palette. Shared by containers, volumes
 * and networks so all three open on the same source-of-truth section.
 */
export function ComposeExcerptSection({
  path,
  start,
  lines,
  ariaLabel,
  external,
  actions,
}: {
  path: string
  start: number
  lines: string[]
  ariaLabel: string
  /** Volumes declared `external: true` are mounted by Compose but not owned by it. */
  external?: boolean
  actions?: React.ReactNode
}) {
  const name = path.split("/").at(-1) ?? path
  const end = start + lines.length - 1
  const range = start === end ? `${name}:${start}` : `${name}:${start}–${end}`
  return (
    <Section
      title="Compose"
      count={
        <span className="flex min-w-0 items-center gap-2">
          {external && <Tag>external</Tag>}
          <MonoValue title={path} value={range} className="min-w-0" />
        </span>
      }
      actions={actions}
    >
      <Well aria-label={ariaLabel} className={cn(CODE_GROUP, "max-h-[28rem] py-4 pr-5 pl-2")}>
        <YamlLines lines={lines} start={start} className="[&_[data-slot=code-gutter]]:pl-3" />
      </Well>
    </Section>
  )
}

const PIECE = {
  key: CODE.key,
  punct: CODE.punct,
  value: CODE.string,
  comment: CODE.comment,
  plain: undefined,
} as const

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

/** Keep long labels behind the count. Images with visible publisher facts offer the remaining labels as “N more”. */
export function LabelsButton({
  labels,
  more = false,
}: {
  labels: [string, string][]
  more?: boolean
}) {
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
        <ul aria-label="Labels" className="flex flex-col gap-1 font-id text-xs leading-relaxed">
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
