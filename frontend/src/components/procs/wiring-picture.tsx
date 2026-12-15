"use client"

import { createRef, useMemo, useRef, useState, type RefObject } from "react"
import Link from "next/link"
import { nameSays, shownWords } from "@/lib/label-words"
import { cn } from "@/lib/utils"
import { WireNode } from "@/components/wire/wire"
import { WireLane } from "@/components/wire/wire-lane"
import { useMotionHeld } from "@/components/wire/use-motion-held"
import { Section } from "@/components/section"
import { AnimatedBeam } from "@/components/ui/animated-beam"

export type WireTone = "default" | "warning" | "danger"

/** One thing drawn beside the subject, with the line between them. */
export type PictureNode = {
  id: string
  mark: React.ReactNode
  eyebrow: string
  title: React.ReactNode
  hint?: React.ReactNode
  wire: { tone: WireTone; dashed: boolean; carries: boolean }
  /** Where a press on it goes. */
  open?: () => void
  href?: string
  label?: string
}

export type PictureLane = {
  title: string
  nodes: PictureNode[]
  /** Drawn in the lane's place when it has nothing. */
  empty: React.ReactNode
}

/**
 * The subject in the middle with what stands on either side of it, wired:
 * the process page draws what supervises and started a process on the left
 * and what it started and listens on the right, the service page what starts
 * a unit and what it runs. One layout, so a reader who has understood one
 * has understood the other (§ wiring pictures, `components/wire/wire`).
 *
 * A node's line pulses while something flows on it (`wire.carries`), is
 * dashed while the subject is not running, and takes the warning or danger
 * hue when the node is what is wrong. Hovering a node dims the others.
 * Narrower than `lg` the lanes stack and no lines are drawn, so each node
 * says in words what it is.
 */
export function WiringPicture({
  title,
  left,
  right,
  center,
}: {
  title: string
  left: PictureLane
  right: PictureLane
  center: {
    mark: React.ReactNode
    eyebrow?: React.ReactNode
    title: React.ReactNode
    hint?: React.ReactNode
  }
}) {
  const container = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const held = useMotionHeld()
  const ids = ["c", ...left.nodes.map((n) => n.id), ...right.nodes.map((n) => n.id)].join("\n")
  const refs = useMemo(() => {
    const map = new Map<string, RefObject<HTMLSpanElement | null>>()
    for (const id of ids.split("\n")) map.set(id, createRef<HTMLSpanElement>())
    return map
  }, [ids])
  const middle = refs.get("c")!
  const watch = (id: string) => ({
    onPointerEnter: () => setFocus(id),
    onPointerLeave: () => setFocus((held) => (held === id ? null : held)),
  })
  const dim = (id: string) => focus !== null && focus !== id && focus !== "c"
  const port = 26

  return (
    <Section title={title}>
      <div role="group" aria-label={title} className="relative animate-rise py-2">
        <div ref={container} className="relative">
          {left.nodes.map((node, index) => (
            <AnimatedBeam
              key={`${node.id}→c`}
              containerRef={container}
              fromRef={refs.get(node.id)!}
              toRef={middle}
              shape="s"
              startXOffset={port}
              endXOffset={-port - 4}
              still={!node.wire.carries || held}
              dashed={node.wire.dashed}
              tone={node.wire.tone}
              duration={2.4}
              delay={index * 0.35}
              className={cn("transition-opacity max-lg:hidden", dim(node.id) && "opacity-15")}
            />
          ))}
          {right.nodes.map((node, index) => (
            <AnimatedBeam
              key={`c→${node.id}`}
              containerRef={container}
              fromRef={middle}
              toRef={refs.get(node.id)!}
              shape="s"
              startXOffset={port + 4}
              endXOffset={-port}
              still={!node.wire.carries || held}
              dashed={node.wire.dashed}
              tone={node.wire.tone}
              duration={2.8}
              delay={(index % 6) * 0.35}
              className={cn("transition-opacity max-lg:hidden", dim(node.id) && "opacity-15")}
            />
          ))}
          <div className="relative grid gap-y-8 lg:grid-cols-[minmax(0,1fr)_clamp(2.5rem,5vw,5rem)_minmax(0,0.8fr)_clamp(2.5rem,5vw,5rem)_minmax(0,1fr)] lg:items-center">
            <WireLane title={left.title} count={left.nodes.length} align="end">
              {left.nodes.length === 0 ? (
                <li>{left.empty}</li>
              ) : (
                left.nodes.map((node) => (
                  <PictureItem
                    key={node.id}
                    node={node}
                    align="end"
                    markRef={refs.get(node.id)!}
                    dimmed={dim(node.id)}
                    {...watch(node.id)}
                  />
                ))
              )}
            </WireLane>
            <div aria-hidden className="hidden lg:block" />
            <div className="min-w-0 lg:flex lg:justify-center lg:pb-16">
              <WireNode
                align="center"
                mark={
                  <span ref={middle} className="relative flex" {...watch("c")}>
                    {center.mark}
                  </span>
                }
                eyebrow={center.eyebrow}
                title={center.title}
                hint={center.hint}
              />
            </div>
            <div aria-hidden className="hidden lg:block" />
            <WireLane title={right.title} count={right.nodes.length}>
              {right.nodes.length === 0 ? (
                <li>{right.empty}</li>
              ) : (
                right.nodes.map((node) => (
                  <PictureItem
                    key={node.id}
                    node={node}
                    markRef={refs.get(node.id)!}
                    dimmed={dim(node.id)}
                    {...watch(node.id)}
                  />
                ))
              )}
            </WireLane>
          </div>
        </div>
      </div>
    </Section>
  )
}

function PictureItem({
  node,
  align,
  markRef,
  dimmed,
  onPointerEnter,
  onPointerLeave,
}: {
  node: PictureNode
  align?: "start" | "end"
  markRef: RefObject<HTMLSpanElement | null>
  dimmed: boolean
  onPointerEnter: () => void
  onPointerLeave: () => void
}) {
  // A node named by its `label` ("Open the PM2 daemon, PID 900") lays its
  // link or button over its words rather than wrapping them: round them it
  // held words its name did not, and a voice user who says what they see
  // could not press it (WCAG 2.5.3, axe `label-content-name-mismatch`). The
  // words stay readable after the press, as they are drawn. The node shows
  // its eyebrow and then its title ("Writes to", "The journal"), and a voice
  // user says the title, so a label that does not say both is led by them:
  // "Writes to The journal: Read its journal". Led by the eyebrow alone, the
  // name left out the one word on the node that told it from its neighbours.
  const labelled = Boolean(node.label && (node.href || node.open))
  const shown = shownWords(node.title)?.trim()
  const lead = [node.eyebrow, shown].filter(Boolean).join(" ")
  const name =
    node.label && !nameSays(node.label, [node.eyebrow, <p key="title">{node.title}</p>])
      ? `${lead}: ${node.label}`
      : node.label
  const drawn = (
    <WireNode
      align={align}
      mark={
        <span ref={markRef} className="flex">
          {node.mark}
        </span>
      }
      eyebrow={node.eyebrow}
      title={node.title}
      hint={node.hint}
    />
  )
  const box = cn(
    "-m-1.5 block w-[calc(100%+0.75rem)] rounded-lg p-1.5 text-left transition-colors",
    align === "end" && "lg:text-right",
  )
  const face = cn(box, "focus-ring-inset hover:bg-row-hover")
  const over = "absolute inset-0 rounded-lg focus-ring-inset"
  return (
    <li
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className={cn("min-w-0 transition-opacity", dimmed && "opacity-40")}
    >
      {labelled ? (
        <div className={cn(box, "relative has-[>[data-slot=node-press]:hover]:bg-row-hover")}>
          {drawn}
          {node.href ? (
            <Link data-slot="node-press" href={node.href} aria-label={name} className={over} />
          ) : (
            <button
              data-slot="node-press"
              type="button"
              onClick={node.open}
              aria-label={name}
              className={over}
            />
          )}
        </div>
      ) : node.href ? (
        <Link href={node.href} className={face}>
          {drawn}
        </Link>
      ) : node.open ? (
        <button type="button" onClick={node.open} className={face}>
          {drawn}
        </button>
      ) : (
        drawn
      )}
    </li>
  )
}
