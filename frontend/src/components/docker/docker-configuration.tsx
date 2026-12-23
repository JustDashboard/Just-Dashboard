"use client"

import Link from "next/link"
import { Eye, EyeOff } from "@/components/icons"
import { Section } from "@/components/section"
import { Well } from "@/components/panel"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { CODE, CodeLines } from "@/components/code"
import { yamlPieces } from "@/components/docker/container-settings"

/**
 * Scroll container for a Docker resource's Configuration view: keeps the
 * centred settings column aligned with the page views on desktop, while
 * allowing framed blocks (such as Docker inspect) to bleed cleanly on phones.
 */
export const CONFIGURATION_SCROLL =
  "-mx-(--bleed) min-h-0 flex-1 overflow-y-auto px-(--bleed) [--bleed:1.25rem] in-data-[focused=true]:[--bleed:0px] sm:[--bleed:0px]"

/** Centred D8 reading column inside a Docker resource's Configuration view. */
export const CONFIGURATION_COLUMN =
  "settings-column flex flex-col gap-8 px-(--focus-inset) pt-0 pb-16"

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
          <span className="min-w-0 font-mono wrap-anywhere" title={path}>
            {range}
          </span>
        </span>
      }
      actions={actions}
    >
      <Well aria-label={ariaLabel} className="max-h-[28rem] p-0 py-3 pr-3">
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
