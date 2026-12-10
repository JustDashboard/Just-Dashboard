"use client"

import { DashboardMark } from "@/components/logo"
import { ChoiceRow } from "@/components/choice-row"
import { ProductLogos, imageProducts } from "@/components/product-logo"
import { Status, type DotTone } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { TEXT_TONE } from "@/components/tone"
import { plural } from "@/lib/format"
import type { ComposeStack } from "@/lib/types"
import { cn } from "@/lib/utils"
import { stackLabel, stackTone } from "@/components/docker/stack-state"
import {
  declaredUp,
  stackContainers,
  type ServiceSegment,
  type StackLine,
} from "@/components/docker/stack-readings"
import { isDashboardStack } from "@/components/docker/containers"

/**
 * One compose stack as the Docker overview's card (`ChoiceRow`), half a page
 * wide: what it is made of as its services' products, its name and the
 * directory it was found in, its state with how much of it is up, and its
 * services as a strip of their states.
 *
 * The Stacks page drew the same card with its figures in columns until
 * 9 Dec 2026; it is a table now (`stack-list.tsx`), as the Containers page is.
 */
export function StackChoiceRow({ line, arrow = true }: { line: StackLine; arrow?: boolean }) {
  const { stack } = line
  const href = `/docker/stacks/${encodeURIComponent(stack.name)}`
  const words = stateWords(line)
  const state = (
    <Status
      tone={words.tone}
      live={stack.state === "running" && line.bucket !== "failing"}
      label={words.word}
    />
  )
  return (
    <ChoiceRow
      href={href}
      verb={`Open ${stack.name}`}
      workspaceItem={{ id: `stack:${stack.name}`, name: stack.name }}
      arrow={arrow}
      leading={
        // A fixed box, so every name starts on one edge whether the stack is
        // one product or four.
        <span className="flex w-9 items-center sm:w-[4.75rem]">
          {/* One tile in the phone's 36px box: the dashboard's own mark alone
              where it leads, as two tiles were 52px and ran into the name. */}
          <span className="sm:hidden">
            <ProductLogos
              ids={stackLead(line) ? [] : stackProducts(stack).slice(0, 1)}
              lead={stackLead(line)}
              ring="ring-choice-surface"
            />
          </span>
          <span className="max-sm:hidden">
            <ProductLogos
              ids={stackProducts(stack)}
              lead={stackLead(line)}
              ring="ring-choice-surface"
              room={3}
            />
          </span>
        </span>
      }
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{stack.name}</span>
          <StackTags stack={stack} />
        </span>
      }
      description={
        <>
          <span className="numeric md:hidden">
            <span className={TEXT_TONE[words.tone]}>{words.word}</span>
            {" · "}
            {words.short}
          </span>
          <span className="max-md:hidden">
            <span className="font-mono" title={stack.workingDir}>
              {stack.workingDir || "no compose directory"}
            </span>
          </span>
        </>
      }
      trailing={
        // The state, how much of it is up, and the strip under them in place
        // of a second line of words.
        <span className="w-40 min-w-0 max-md:hidden" data-stack-state>
          <span className="flex items-center justify-between gap-2">
            {state}
            <span className="numeric text-hint text-muted-foreground">{words.short}</span>
          </span>
          <span className="mt-2 block">
            <ServiceStrip segments={line.segments} />
          </span>
        </span>
      }
    />
  )
}

/**
 * A stack's state in a row's words: the word and how much of it is up. A
 * stack with a failing service is Failing, in red, as the Stacks list says it
 * (`stackBucket`), where the server's word would be Partially running,
 * Degraded or even Stopped.
 */
export function stateWords(line: StackLine): { word: string; tone: DotTone; short: string } {
  const { stack } = line
  const failing = line.bucket === "failing"
  return {
    word: failing ? "Failing" : stackLabel(stack.state),
    tone: failing ? "danger" : stackTone(stack.state),
    short: !stack.deployed ? `${stack.total} defined` : `${declaredUp(line)}/${stack.total} up`,
  }
}

export function stackProducts(stack: ComposeStack) {
  const images = stack.services.map((s) => s.image).filter(Boolean)
  return images.length > 0 ? imageProducts(images) : ["docker-compose"]
}

/**
 * The dashboard's own stack is drawn as the dashboard: its images alone read
 * as a Caddy. Read off its containers as the Containers list reads them, so a
 * dashboard run under another project name is the dashboard too, and by the
 * server's word (`own`) where they do not say so, as the Stacks list draws it.
 */
function stackLead(line: StackLine) {
  return line.stack.own || isDashboardStack(line.stack.name, stackContainers(line)) ? (
    <DashboardMark />
  ) : undefined
}

/** What the stack is beyond its state: a leftover it runs, or no file to act from. */
function StackTags({ stack }: { stack: ComposeStack }) {
  return (
    <>
      {stack.orphans.length > 0 && (
        <Tag
          tone="warning"
          title={`${stack.orphans.join(", ")} ${stack.orphans.length === 1 ? "is" : "are"} running under this project name and no longer in the compose file. A deploy removes ${stack.orphans.length === 1 ? "it" : "them"}.`}
        >
          {plural(stack.orphans.length, "orphan")}
        </Tag>
      )}
      {!stack.managed && (
        <Tag title="No compose file reachable from this dashboard, so this stack is read-only here.">
          read-only
        </Tag>
      )}
    </>
  )
}

const SEGMENT_TONE: Record<ServiceSegment["state"], string> = {
  missing: "bg-meter-track",
  running: "bg-success",
  starting: "bg-warning",
  failing: "bg-destructive",
  stopped: "bg-muted-foreground/40",
  // Done, not down: the stopped grey, and its word says which.
  finished: "bg-muted-foreground/40",
}

/**
 * Each service the project declares as one segment, in its state's tone
 * (`serviceSegments`): up, failing, stopped or finished, or not created. A project that
 * was never deployed is a row of empty track, which is what it is.
 */
export function ServiceStrip({ segments }: { segments: ServiceSegment[] }) {
  if (segments.length === 0) return null
  return (
    <span
      role="img"
      aria-label={segments.map((s) => `${s.name} ${s.word}`).join(", ")}
      className="flex h-1 w-full gap-0.5"
    >
      {segments.map((s) => (
        <span
          key={s.name}
          title={`${s.name}: ${s.word}`}
          className={cn("h-full flex-1 rounded-full transition-colors", SEGMENT_TONE[s.state])}
        />
      ))}
    </span>
  )
}
