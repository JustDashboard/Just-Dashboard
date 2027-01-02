"use client"

import { useEffect, useRef, useState } from "react"
import { Clock, Inbox, LockClosed, Question } from "@/components/icons"
import { ApiError } from "@/lib/api"
import { asSentence, plural, sentenceCase } from "@/lib/format"
import { MessageMark } from "@/components/message-mark"
import { useGrouped } from "@/components/panel"
import { ServerEvidence } from "@/components/server-evidence"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { Tone } from "@/components/tone"
import { absentFromError } from "@/components/missing-thing-model"
// A cycle by design: `MissingOrError` there draws this, and this draws the
// absence through `MissingScreen`. Both are read only while rendering, never
// while the modules load, so either may load first.
import { MissingScreen } from "@/components/missing-thing"

type Glyph = React.ComponentType<{ className?: string }>

/**
 * "Nothing here" for a region that is already inside something — a rail's list
 * of tables, a panel body under a filter, the saved-queries column.
 *
 * One sentence, centred in the space it was given, where `EmptyState` with its
 * glyph, title and verb would be more than the region is about.
 *
 * - `dense` is the size inside a rail or a picker, where the regular note's
 *   48px of air above and below is most of what the rail shows: the hint
 *   step, a third of the padding. The rails had five paddings between them.
 * - `action` is the one way out, under the sentence: "Clear the search" for
 *   a filter that matched nothing. A no-match line with no Clear left the
 *   reader to find the field and empty it by hand.
 * - `as` is the element: `li` for a note that stands in a list's place
 *   inside the `<ul>`, `div` where the note sits in a block of its own.
 */
export function EmptyNote({
  children,
  action,
  dense,
  as: Element = "p",
  className,
  ...props
}: React.HTMLAttributes<HTMLElement> & {
  action?: { label: string; onClick: () => void }
  dense?: boolean
  as?: "p" | "li" | "div"
}) {
  return (
    <Element
      data-slot="empty-note"
      data-dense={dense ? "" : undefined}
      className={cn(
        "text-center text-muted-foreground",
        dense ? "px-2 py-3 text-hint" : "px-3 py-6 text-body",
        className,
      )}
      {...props}
    >
      {children}
      {action && (
        <span className={cn("flex justify-center", dense ? "mt-1.5" : "mt-2")}>
          <Button type="button" size="xs" variant="ghost" onClick={action.onClick}>
            {action.label}
          </Button>
        </span>
      )}
    </Element>
  )
}

/**
 * A list, a page or a section with nothing in it yet: the glyph, a title, a
 * sentence and the verb that fills it.
 *
 * Text in the place the list would take, with no box around it: a dashed edge
 * is what a drop zone has, and there is nothing to drop here. The glyph is
 * drawn bare, at the height of the title's line (§14).
 */
export function EmptyState({
  title,
  description,
  icon: Icon = Inbox,
  mark,
  action,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  title: string
  description?: React.ReactNode
  icon?: Glyph
  /**
   * What the list would hold, drawn as itself in place of the glyph — the
   * products a list of channels or credentials is built for, as
   * `ProductLogos` (§14). An empty list that shows the Discord, Slack and
   * Telegram marks says what goes in it before the sentence under it does.
   */
  mark?: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex min-w-0 flex-col items-center justify-center gap-3 px-6 py-12 text-center",
        className,
      )}
      {...props}
    >
      {mark ?? <Icon aria-hidden className="size-5 shrink-0 text-muted-foreground" />}
      <div className="space-y-1">
        <p className="text-body font-medium">{title}</p>
        {description && (
          <p className="mx-auto max-w-md text-xs leading-relaxed text-balance text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {action}
    </div>
  )
}

/**
 * A section an account without the administrator role may not open: one
 * phrase, "<What> needs an administrator", and one glyph, the lock. The pages
 * said it three ways ("requires the admin capability", "needs the admin
 * capability", "needs an administrator") under six glyphs.
 *
 * It is drawn under the page's own identity header, so the page keeps its
 * shape for the reader who cannot use it. `why` is one sentence where the
 * closed door is not obvious; `action` is the way out.
 */
export function NeedsAdmin({
  what,
  why,
  icon = LockClosed,
  action,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  /** What is closed, as the sentence's subject: "Packet captures". */
  what: string
  why?: React.ReactNode
  icon?: Glyph
  action?: React.ReactNode
}) {
  return (
    <EmptyState
      data-slot="needs-admin"
      icon={icon}
      title={`${what} ${needsVerb(what)} an administrator`}
      description={why}
      action={action}
      className={className}
      {...props}
    />
  )
}

/**
 * "need" after a plural subject the caller names ("Server diagnostics"), and
 * "needs" after anything else. A subject is plural when its last word ends on
 * an s that is not a double s ("Access" stays one thing). An act is one thing
 * whatever it is done to ("Creating virtual machines").
 */
export function needsVerb(what: string): "need" | "needs" {
  if (/^\w+ing\s/i.test(what.trim())) return "needs"
  const last = what.trim().split(/\s+/).pop() ?? ""
  return /[^s]s$/i.test(last) && !/(ss|us|is)$/i.test(last) ? "need" : "needs"
}

/** How long a throttled read waits to ask again when the answer did not say. */
const THROTTLE_WAIT_MS = 10_000
/**
 * Past what the server asked for: a page that polls asks again by itself the
 * moment the wait ends (`hooks/poll-loop.ts`), and a second request then would
 * be the one the limiter counts against it.
 */
const THROTTLE_GRACE_MS = 1_500

/**
 * Renders a fetch failure.
 *
 * A module that is simply not present on this host (no Docker socket, no
 * systemd, a program not installed, no proxy) is not a failure: it is drawn as
 * the designed absence, `MissingThing` at block size, with the step that
 * fixes it (`absentFromError`). It was a calm box reading "Not available on
 * this host", which said less than the screen written for it.
 *
 * A read names itself with `what`: the headline is "Could not read <what>"
 * where the server did not say what it was attempting, the server's words go
 * under it as a sentence, and Try again is offered whether or not the server
 * marked the failure worth repeating — a reader looking at a hole in the page
 * has no other way to fill it than to reload everything around it. `every`
 * says how often the page asks again by itself. A press stays pending until
 * the read it started settles: a new failure is a new error, and a success
 * takes this block away.
 *
 * Two more answers are things that happen, not things that broke, and are
 * drawn as calmly. An item that is not there (404): an old link to a project,
 * a job or a drawing that was since removed used to open on a red box reading
 * "not found". And a server that asked for a pause (429), which is the most
 * retryable answer there is: the message offers Try again and asks again
 * by itself when the wait the server named is over. Try again pressed before
 * then is pending until that same moment rather than asking at once.
 *
 * The API words its messages to sit inside other text, lower case and without
 * a full stop. Here they stand alone, so the headline gets its capital and a
 * reason its full stop (`sentenceCase`, `asSentence`): once, in this component,
 * for every page that shows a failure.
 */
export function ErrorState({
  error,
  className,
  onRetry,
  retryable,
  what,
  every,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  error: Error
  /**
   * Reads only. A 429 schedules this without a press. Keep mutations on their own button.
   * Offered when the server said the failure is worth trying again, when the
   * read names itself with `what`, or when `retryable` says so.
   */
  onRetry?: () => void
  /** Safe read operations can explicitly offer another attempt after transport failure. */
  retryable?: boolean
  /** What the block would have shown, for the headline: "the busiest statements". */
  what?: string
  /** How often the page asks again by itself: "30 seconds". */
  every?: string
}) {
  const api = error instanceof ApiError ? error : undefined
  const absent = absentFromError(error)
  const missing = !absent && api?.status === 404
  const throttled = !absent && api?.status === 429
  const kind = missing ? "missing" : throttled ? "throttled" : "failed"
  const calm = kind !== "failed"

  // The pause ends by itself. The latest `onRetry` is kept beside the timer so
  // that a parent drawing again does not start the wait over.
  const wait = (api?.retryAfterMs ?? THROTTLE_WAIT_MS) + THROTTLE_GRACE_MS
  const retry = useRef(onRetry)
  useEffect(() => {
    retry.current = onRetry
  })
  // When the pause ends: the one deadline the timer and Try again both keep.
  const due = useRef(0)
  useEffect(() => {
    if (!throttled) return
    due.current = Date.now() + wait
    const timer = setTimeout(() => retry.current?.(), wait)
    return () => clearTimeout(timer)
  }, [throttled, wait, error])

  const [asked, setAsked] = useState<Error>()
  const offered =
    onRetry !== undefined &&
    (throttled || (retryable ?? (what !== undefined || api?.retryable === true)))
  const again = offered && (
    <Button
      type="button"
      size={absent ? "sm" : "xs"}
      variant="outline"
      pending={asked === error}
      onClick={() => {
        setAsked(error)
        // Pressed during the pause, it waits for the timer's read: asking now
        // cut short the wait the server named (a poller's `refresh` cancels
        // its own), and the request it made was one more the limiter counted.
        if (throttled && Date.now() < due.current) return
        onRetry()
      }}
    >
      Try again
    </Button>
  )

  if (absent) {
    return <MissingScreen missing={absent} size="block" retry={again} className={className} />
  }

  const headline =
    api?.operation && api?.resource
      ? `Could not ${api.operation} ${api.resource}`
      : what
        ? `Could not read ${what}`
        : api?.message
          ? sentenceCase(api.message)
          : "Something went wrong"

  // The server sometimes sends the same words in two fields. Keep one
  // readable explanation and preserve distinct tool output for inspection.
  const message = (api?.operation || !api || what) && error.message ? asSentence(error.message) : ""
  const explanation = api?.reason
    ? asSentence(api.reason)
    : missing
      ? "It may have been removed or renamed."
      : ""
  const reason = explanation !== message && explanation !== asSentence(headline) ? explanation : ""
  const detail = api?.raw && api.raw !== api.message && api.raw !== api.reason ? api.raw : ""
  const repeat = again && !throttled ? every : undefined
  const hasDetails = message || reason || detail || throttled || repeat
  return (
    <Notice
      live={calm ? "status" : "alert"}
      tone={calm ? "default" : "danger"}
      icon={missing ? Question : throttled ? Clock : undefined}
      data-slot="error-state"
      data-kind={kind}
      {...props}
      title={headline}
      className={className}
      action={!hasDetails && again}
    >
      {hasDetails && (
        <div className="space-y-1">
          {message && <p>{message}</p>}
          {reason && <p>{reason}</p>}
          {throttled && (
            <p>
              {onRetry
                ? `Retrying in ${plural(Math.ceil(wait / 1000), "second")}.`
                : `Wait ${plural(Math.ceil(wait / 1000), "second")} before trying again.`}
            </p>
          )}
          {detail && <ServerEvidence raw={detail} />}
          {again && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
              {again}
              {repeat && <span>Retries every {repeat}.</span>}
            </div>
          )}
        </div>
      )}
    </Notice>
  )
}

/** A message's ground: a wash of its tone, and for a neutral one the ground of a group. */
const NOTICE_GROUND: Record<Tone, string> = {
  default: "bg-card",
  success: "bg-wash-success",
  warning: "bg-wash-warning",
  danger: "bg-wash-danger",
}

/**
 * One message, in the flow of the page. Its mark shares the title's first
 * line. A short action fits beside it and longer actions follow the reason.
 *
 * It is a small group of its own, tinted in what it says and without an edge.
 * Inside a group it is a part of that group: a tighter corner, and a neutral
 * message steps up from the ground it is on.
 *
 * Use `live` only for news. A warning that is already on the page when
 * someone opens it should not interrupt whatever a screen reader is reading.
 */
export function Notice({
  title,
  icon,
  action,
  tone = "default",
  live,
  children,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  title: React.ReactNode
  /** Optional context for a neutral message. Other tones supply their own mark. */
  icon?: Glyph
  action?: React.ReactNode
  tone?: Tone
  live?: "status" | "alert"
}) {
  const grouped = useGrouped()
  return (
    <div
      role={live}
      data-slot="notice"
      data-tone={tone}
      {...props}
      className={cn(
        "min-w-0 border border-transparent wrap-anywhere",
        grouped ? "rounded-lg px-3.5 py-2.5" : "rounded-group px-5 py-3.5",
        grouped && tone === "default" ? "bg-row-hover" : NOTICE_GROUND[tone],
        className,
      )}
    >
      <div
        className={cn(
          "min-w-0",
          action ? "flex flex-wrap items-center justify-between gap-x-3 gap-y-1" : "space-y-1",
        )}
      >
        <p className="min-w-0 text-body font-medium text-foreground">
          <MessageMark tone={tone} icon={icon} />
          {title}
        </p>
        {/* On a phone what to press comes after what it is about. */}
        {action && children ? <div className="max-w-full max-sm:order-last">{action}</div> : action}
        {children && (
          <div
            className={cn(
              "min-w-0 text-hint leading-relaxed text-muted-foreground",
              action && "basis-full",
            )}
          >
            {children}
          </div>
        )}
      </div>
    </div>
  )
}
