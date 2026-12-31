"use client"

import Link from "@/components/link"
import {
  BranchPlus,
  ChatBubble,
  CheckCircle,
  Eye,
  GitTag,
  StarFill,
  Trash,
  UserPlus,
} from "@/components/icons"
import { relativeTime, timestamp } from "@/lib/format"
import { githubRepoHref } from "@/lib/github"
import type { GitHubEvent } from "@/lib/github-types"
import { cn } from "@/lib/utils"
import {
  IssueMark,
  SourceCommit,
  SourceFork,
  SourceMerge,
  SourcePull,
} from "@/components/git/glyphs"
import { eventWords } from "@/components/github/home/model"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyNote } from "@/components/state"

type Glyph = React.ComponentType<{ className?: string; style?: React.CSSProperties }>

/**
 * Each event's mark, in the colour GitHub gives the same thing: a merge is
 * violet, an opened request or issue green, a closed one red, a star amber.
 * What has no colour of its own (a push, a comment) is the muted ink.
 */
function markOf(event: GitHubEvent): { glyph: Glyph; colour?: string } {
  const action = event.action ?? ""
  switch (event.kind) {
    case "push":
      return { glyph: SourceCommit }
    case "pull":
      if (action === "merged") return { glyph: SourceMerge, colour: "var(--pull-merged)" }
      if (action === "closed") return { glyph: SourcePull, colour: "var(--pull-closed)" }
      return { glyph: SourcePull, colour: "var(--pull-open)" }
    case "issue":
      return {
        glyph: IssueMark,
        colour: action === "closed" ? "var(--pull-merged)" : "var(--pull-open)",
      }
    case "comment":
      return { glyph: ChatBubble }
    case "review":
      return action === "approved"
        ? { glyph: CheckCircle, colour: "var(--pull-open)" }
        : { glyph: ChatBubble }
    case "create":
      return event.refType === "tag" ? { glyph: GitTag } : { glyph: BranchPlus }
    case "delete":
      return { glyph: Trash, colour: "var(--pull-closed)" }
    case "star":
      return { glyph: StarFill, colour: "var(--tag-amber)" }
    case "fork":
      return { glyph: SourceFork }
    case "release":
      return { glyph: GitTag, colour: "var(--pull-open)" }
    case "public":
      return { glyph: Eye }
    case "member":
      return { glyph: UserPlus }
  }
}

// The event and repository sit side by side on a desk. Once stacked,
// each needs its own press box. Keep the rhythm for an event with no link.
// Truncation clips a pseudo-element, so give the links the space directly:
// the first stands at the foot of its box and the second at the head of its
// own, so the two lines read as one entry and the room falls between entries.
const LINE =
  "flex min-h-12 min-w-0 items-center gap-3 sm:min-h-10 pointer-coarse:min-h-22 sm:pointer-coarse:min-h-11 @max-3xs/activity:items-start @max-3xs/activity:gap-0.5 @max-3xs/activity:py-2 [&_a]:min-h-6 [&_a]:min-w-6 [&_a]:content-center pointer-coarse:[&_a]:min-h-11 pointer-coarse:[&_a]:min-w-11"

/** The repository an event happened in: its page here when the page lists it, else GitHub's. */
function RepositoryLink({
  repository,
  here,
  connection,
  className,
}: {
  repository: string
  here: boolean
  connection: number
  className?: string
}) {
  const look = cn(
    "min-w-0 shrink truncate rounded-sm font-id text-xs text-foreground focus-ring hover:underline @max-3xs/activity:wrap-anywhere @max-3xs/activity:whitespace-normal max-sm:pointer-coarse:content-start!",
    className,
  )
  return here ? (
    <Link href={githubRepoHref(repository, { account: connection })} className={look}>
      {repository}
    </Link>
  ) : (
    <a
      href={`https://github.com/${repository}`}
      target="_blank"
      rel="noopener noreferrer"
      className={look}
    >
      {repository}
    </a>
  )
}

/**
 * What the account did lately in public, as GitHub's feed says it (the App
 * asks for no account permission, so GitHub hands over public events only):
 * one line an event,
 * newest first — its mark in GitHub's colour, the sentence with its object
 * (a branch, a request, a release) set apart and linked to GitHub, the
 * repository, which opens here when the page lists it, and how long ago.
 */
export function ActivityFeed({
  events,
  loading,
  listed,
  connection,
  count = 10,
}: {
  events?: GitHubEvent[]
  loading: boolean
  listed: Set<string>
  connection: number
  count?: number
}) {
  if (!events) {
    return loading ? (
      <ul aria-hidden className="min-w-0">
        {Array.from({ length: 5 }, (_, index) => (
          <li key={index} className={LINE}>
            <Skeleton className="size-7 rounded-md" />
            <Skeleton className="h-4 w-2/3" />
          </li>
        ))}
      </ul>
    ) : (
      <EmptyNote>GitHub did not share the activity.</EmptyNote>
    )
  }
  if (events.length === 0) return <EmptyNote>Nothing public done lately.</EmptyNote>
  return (
    <ol
      aria-label="Recent activity"
      data-slot="github-activity"
      // Each entry holds two press boxes on a phone, so half as many fit a screen.
      className="@container/activity min-w-0 max-sm:[&>li:nth-child(n+6)]:hidden"
    >
      {events.slice(0, count).map((event) => {
        const { glyph: Mark, colour } = markOf(event)
        const { verb, object } = eventWords(event)
        const here = listed.has(event.repository.toLowerCase())
        const mono = event.kind === "push" || event.kind === "create" || event.kind === "delete"
        return (
          <li key={event.id} className={LINE} data-kind={event.kind}>
            <span className="grid size-7 shrink-0 place-items-center rounded-md bg-fill @max-3xs/activity:size-4">
              <Mark
                aria-hidden
                className={cn("size-3.5", !colour && "text-muted-foreground")}
                style={colour ? { color: colour } : undefined}
              />
            </span>
            <div className="min-w-0 flex-1">
              <p
                className={cn(
                  "flex min-w-0 items-baseline gap-1 text-body @max-3xs/activity:flex-col @max-3xs/activity:gap-0.5",
                  // With nothing to press, the words still stand at the foot
                  // of a press box, on the icon's centre with the line under.
                  !(object && event.htmlUrl) && "max-sm:pointer-coarse:pt-6",
                )}
              >
                <span className="shrink-0 text-muted-foreground @max-3xs/activity:max-w-full">
                  {verb}
                </span>{" "}
                {object &&
                  (event.htmlUrl ? (
                    <a
                      href={event.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cn(
                        "min-w-0 truncate rounded-sm font-medium focus-ring hover:underline @max-3xs/activity:wrap-anywhere @max-3xs/activity:whitespace-normal max-sm:pointer-coarse:content-end!",
                        mono && "font-id text-xs",
                      )}
                    >
                      {object}
                    </a>
                  ) : (
                    <span
                      className={cn(
                        "min-w-0 truncate font-medium @max-3xs/activity:wrap-anywhere @max-3xs/activity:whitespace-normal",
                        mono && "font-id text-xs",
                      )}
                    >
                      {object}
                    </span>
                  ))}
                {/* Where it happened ends the line on a desk; a phone gives it
                    a line of its own under the sentence, with the time. */}
                {object && (
                  <span className="shrink-0 text-muted-foreground max-sm:hidden"> in</span>
                )}{" "}
                <RepositoryLink
                  repository={event.repository}
                  here={here}
                  connection={connection}
                  className="max-w-[45%] max-sm:hidden"
                />
              </p>
              <p className="flex min-w-0 items-baseline gap-1.5 text-hint text-muted-foreground sm:hidden @max-3xs/activity:mt-0.5 @max-3xs/activity:flex-wrap @max-3xs/activity:gap-y-0.5">
                <RepositoryLink repository={event.repository} here={here} connection={connection} />{" "}
                <span aria-hidden className="@max-3xs/activity:hidden">
                  ·
                </span>{" "}
                <time dateTime={event.createdAt} className="numeric shrink-0">
                  {relativeTime(event.createdAt)}
                </time>
              </p>
            </div>
            <time
              dateTime={event.createdAt}
              title={timestamp(event.createdAt)}
              className="numeric shrink-0 text-hint text-muted-foreground max-sm:hidden"
            >
              {relativeTime(event.createdAt)}
            </time>
          </li>
        )
      })}
    </ol>
  )
}
