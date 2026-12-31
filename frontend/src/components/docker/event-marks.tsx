"use client"

import Link from "@/components/link"
import {
  Database,
  Layers,
  CrossCircle,
  Heart,
  Link as LinkGlyph,
  NetworkDevice,
  Pause,
  Play,
  Plus,
  RotateClockwise,
  Stop,
  StopCircle,
  Trash,
  type Icon,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import type { DockerEvent } from "@/lib/types"
import { InitialsMark } from "@/components/user-avatar"
import { ProductGlyph, ProductLogo, imageProduct } from "@/components/product-logo"
import { isCleanExit } from "@/lib/docker-events"
import { shortId } from "@/components/docker/images"

/**
 * How a Docker event is drawn wherever one is a row: the thing it happened to
 * with what happened in its corner, and who did it. A container's and a
 * stack's Events view draw them, and so does the deployment's feed
 * (`deploy/lifecycle-feed.tsx`).
 */

/**
 * What happened, as the glyph in the corner of the thing it happened to, in
 * the tone of a reading of state: an exit that failed in red, a restart in
 * amber, a start or a passing check in green, the bookkeeping quiet.
 */
export const HAPPENED: Record<string, [Icon, string]> = {
  die: [CrossCircle, "text-destructive"],
  oom: [CrossCircle, "text-destructive"],
  kill: [Stop, "text-muted-foreground"],
  restart: [RotateClockwise, "text-warning"],
  start: [Play, "text-success"],
  unpause: [Play, "text-success"],
  healthy: [Heart, "text-success"],
  unhealthy: [Heart, "text-warning"],
  stop: [StopCircle, "text-muted-foreground"],
  pause: [Pause, "text-muted-foreground"],
  create: [Plus, "text-muted-foreground"],
  destroy: [Trash, "text-muted-foreground"],
  connect: [LinkGlyph, "text-muted-foreground"],
  disconnect: [LinkGlyph, "text-muted-foreground"],
}

function happened(event: DockerEvent, loop: boolean) {
  if (loop) return HAPPENED.restart
  if (isCleanExit(event)) return HAPPENED.stop
  if (event.action.startsWith("health_status")) {
    return HAPPENED[event.action.endsWith("unhealthy") ? "unhealthy" : "healthy"]
  }
  return HAPPENED[event.action]
}

const IMAGE_ID = /^(?:sha256:|[0-9a-f]{12}$|[0-9a-f]{64}$)/i

// Docker may supply only an actor ID. The backend puts its first twelve
// characters in name, even when the full ID is a pull's tagged reference.
function eventImage(event: DockerEvent) {
  if (event.image && !IMAGE_ID.test(event.image)) return event.image
  if (event.type !== "image") return
  const name = event.id && event.name === shortId(event.id) ? event.id : event.name
  return name && !IMAGE_ID.test(name) ? name : undefined
}

export function EventMark({
  event,
  product,
  loop = false,
  badge = happened(event, loop),
}: {
  event: DockerEvent
  product?: string
  /** A restart loop folded into one row, drawn by its last exit. */
  loop?: boolean
  /** What happened, where the row says it otherwise: a loop of clean exits is no restart's amber. */
  badge?: [Icon, string]
}) {
  const reference = eventImage(event)
  const named = reference ? imageProduct(reference) : undefined
  const id =
    event.type === "container"
      ? named && named !== "docker"
        ? named
        : (product ?? "docker")
      : event.type === "image"
        ? named
        : undefined
  const fallback =
    event.type === "network" ? NetworkDevice : event.type === "volume" ? Database : Layers
  const Glyph = badge?.[0]
  return (
    <span className="relative z-raised flex shrink-0">
      <ProductLogo id={id} size="sm" fallback={fallback} />
      {Glyph && <CornerGlyph glyph={Glyph} ink={badge[1]} />}
    </span>
  )
}

/** What happened, in the corner of the mark it happened to: parted from it by the ground, as a badge on an avatar is. */
export function CornerGlyph({ glyph: Glyph, ink }: { glyph: Icon; ink: string }) {
  return (
    <span
      aria-hidden
      className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-check bg-control ring-2 ring-[var(--panel-ground,var(--background))]"
    >
      <Glyph className={cn("size-2.5", ink)} />
    </span>
  )
}

/** Who did it: the person whose press the audit log matched, or Docker on its own. */
export function EventWho({ event }: { event: DockerEvent }) {
  if (event.trigger) {
    return (
      <span className="flex shrink-0 items-center gap-1.5">
        <InitialsMark name={event.trigger.actor || "?"} size="xs" />
        <Link
          href={`/audit?action=${encodeURIComponent(event.trigger.action)}`}
          className="rounded-sm text-xs whitespace-nowrap text-foreground focus-ring hover:underline"
          title={`Audit entry ${event.trigger.auditId} — ${event.trigger.action} by ${
            event.trigger.actor || "an unnamed session"
          }. A name and a window, so a likely cause rather than a recorded one.`}
        >
          this dashboard
        </Link>
      </span>
    )
  }
  if (event.source !== "daemon") return null
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <ProductGlyph id="docker" />
      <span
        className="text-xs whitespace-nowrap text-muted-foreground"
        title="Docker acted on its own: a restart policy firing, a health check, or the OOM killer."
      >
        docker itself
      </span>
    </span>
  )
}
