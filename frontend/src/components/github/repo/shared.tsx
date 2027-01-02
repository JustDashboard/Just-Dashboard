"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { ConfirmRequest } from "@/components/confirm-dialog"
import { get } from "@/lib/api"
import { githubRepoApi } from "@/lib/github"
import { recall } from "@/lib/recall"
import { nextStep, readerSignal } from "@/lib/shared-reads"
import type { GitHubAbility, GitHubLabel, GitHubRepositoryDetail } from "@/lib/github-types"
import { cn } from "@/lib/utils"
import { labelColour, reasonFor, type RepoTab } from "@/components/github/repo/model"

/**
 * What every view of one repository shares: the connection it is read
 * through, the repository as last read, its API paths, and a way to read it
 * again after a change. The views read their own lists; the repository
 * itself is read once by the page, and again after every change.
 */
export type RepoContextValue = {
  connection: number
  repo: GitHubRepositoryDetail
  /** When it was asked for (`PollState.asked`). */
  asked?: number
  /** The repository's API path with `suffix` appended. */
  path: (suffix?: string) => string
  /** Reads the repository again: after a change, its abilities and settings may differ. */
  refresh: () => void
  /**
   * Bumped each time the reader asks the page to read everything again (its
   * Refresh key), so a view reads its own lists again too.
   */
  round: number
  /**
   * Opens another view of the page, with that view's own place in the
   * address (`{ pull: "12" }`): a step Back returns from.
   */
  openView: (view: RepoTab, params?: Record<string, string>) => void
  confirm: (request: ConfirmRequest) => void
  /** Why this dashboard account may not change things here (`service.control`), if it may not. */
  controlReason?: string
  /** Why it may not take a destructive act (`destructive`), if it may not. */
  destructiveReason?: string
}

const RepoContext = createContext<RepoContextValue | null>(null)

export const RepoProvider = RepoContext.Provider

export function useRepo(): RepoContextValue {
  const value = useContext(RepoContext)
  if (!value) throw new Error("useRepo outside a GitHub repository page")
  return value
}

/**
 * The address's parameters a view keeps its place in beside `tab` (the pull
 * request or issue open, the branch or workflow picked, the state and label
 * a list of requests or issues is filtered by). They belong to one view, so
 * the page drops them when the reader moves to another.
 */
export const REPO_VIEW_PARAMS = ["pull", "issue", "branch", "workflow", "state", "label"] as const

export function repoPathOf(connection: number, fullName: string) {
  return (suffix = "") => githubRepoApi(connection, fullName, suffix)
}

/**
 * One query parameter of the page's address beside `tab`: the pull request
 * or issue open in place of its list. Opening one is a step Back returns
 * from, so it is pushed; the view itself is never in the history.
 */
export function useOpenParam(name: string): [string | null, (value: string | null) => void] {
  const search = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const value = search.get(name)
  const set = useCallback(
    (next: string | null) => {
      const params = new URLSearchParams(window.location.search)
      // Open the history in one step so Back still has the branch list to return to.
      if (name === "branch" && params.get("tab") === "branches") params.set("tab", "commits")
      if (next === null) params.delete(name)
      else params.set(name, next)
      const query = params.toString()
      router.push(`${pathname}${query ? `?${query}` : ""}`, { scroll: false })
    },
    [name, pathname, router],
  )
  return [value, set]
}

/**
 * Reads again when the page's Refresh bumps `round`, keeping what is drawn
 * until the new answer lands (`usePoll`'s own `refresh`). A read that had
 * `round` among its deps was a new resource each time: its answer was
 * dropped and its ghosts drawn again for a moment, and everything under it
 * moved twice.
 */
export function useReadAgain(round: number, refresh: () => void) {
  const seen = useRef(round)
  useEffect(() => {
    if (seen.current === round) return
    seen.current = round
    refresh()
  }, [round, refresh])
}

/**
 * A disabled control with the reason it cannot be used, on hover and on
 * focus. A disabled button takes neither, so the reason hangs on a wrapper
 * the keyboard can reach.
 */
export function Blocked({
  reason,
  className,
  children,
}: {
  reason: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- takes the keyboard so that its reason can be read without a pointer
          tabIndex={0}
          data-slot="blocked"
          aria-label={reason}
          className={cn("inline-flex rounded-md focus-ring", className)}
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{reason}</TooltipContent>
    </Tooltip>
  )
}

/**
 * A button for an act one ability governs: live when the repository allows
 * it, drawn disabled with the ability's reason when it does not. An act the
 * repository does not offer at all is not drawn; that is the caller's.
 */
export function AbilityButton({
  ability,
  destructive,
  disabledReason,
  ...props
}: React.ComponentProps<typeof Button> & {
  ability: GitHubAbility
  /** The act is destructive, so this dashboard account needs `destructive` too. */
  destructive?: boolean
  /** A reason of the page's own that holds the act even when the ability allows it. */
  disabledReason?: string
}) {
  const reason = useActReason(ability, { destructive }) ?? disabledReason
  if (!reason) return <Button {...props} />
  return (
    <Blocked reason={reason}>
      <Button {...props} disabled onClick={undefined} />
    </Blocked>
  )
}

/**
 * Why an act cannot be taken, or undefined when it can: this dashboard
 * account's own rights first (the server refuses those before it asks
 * GitHub), then the repository's ability with GitHub's reason.
 */
export function useActReason(
  ability: GitHubAbility,
  { destructive = false }: { destructive?: boolean } = {},
): string | undefined {
  const { repo, controlReason, destructiveReason } = useRepo()
  return (
    controlReason ?? (destructive ? destructiveReason : undefined) ?? reasonFor(repo.can, ability)
  )
}

/** A label as GitHub draws it: its own colour as the word's, nothing filled. */
export function LabelTag({ label }: { label: GitHubLabel }) {
  const colour = labelColour(label.color)
  return (
    <span
      data-slot="github-label"
      title={label.description || label.name}
      className="inline-flex h-5 max-w-40 shrink-0 items-center gap-1 rounded-sm bg-surface-sunken px-1.5 text-micro font-medium text-foreground"
    >
      {colour && (
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: colour }} />
      )}
      <span className="truncate">{label.name}</span>
    </span>
  )
}

/**
 * A list GitHub hands out a page at a time, read a page more with each
 * **Show more**: the pages read so far, whether there are more, and a reset
 * when what is listed changes (another state chip, another branch).
 *
 * A list the server keeps in memory for a while (`kept`, the account's pull
 * requests and issues) is read past that memory (`refresh=1`) when the
 * reader asks for it again, by `reload` or by the page's own Refresh
 * bumping `round`, and so are the pages Show more adds to that reading.
 * Anything else is read from wherever the server answers it.
 *
 * With `keepRows`, a list read again (a refresh, a re-read, a reload after an
 * act) that fails keeps the rows it had, and says so in `stale`, as every
 * live list on the dashboard keeps its last reading rather than giving way to
 * a red box (`components/stale.tsx`). A list read afresh for a new filter,
 * or one with no rows yet, still fails as `error`.
 *
 * A list opened again draws the first page it was answered the last time, with
 * `loading` true until it has been read again, as every poll does (`usePoll`).
 */
export function usePages<T, P extends { hasMore: boolean }>(
  path: string | null,
  query: Record<string, string | number | undefined>,
  pick: (page: P) => T[],
  {
    kept = false,
    round = 0,
    keepRows = false,
  }: { kept?: boolean; round?: number; keepRows?: boolean } = {},
) {
  const key = path === null ? null : JSON.stringify([path, query])
  const [state, setState] = useState<{
    key: string | null
    items: T[]
    page: number
    hasMore: boolean
    loading: boolean
    error?: Error
    /** The last page's whole answer, for what it says besides its items (a total). */
    last?: P
    /** Read past the server's memory, so the pages after it are too. */
    bypassed?: boolean
    /** Why the rows are the last reading: the read again after them failed (`keepRows`). */
    stale?: Error
  }>({ key: null, items: [], page: 0, hasMore: false, loading: true })
  // Which list a reload was asked for, so a filter changed after it is read
  // as usual rather than past the server's memory.
  const [ask, setAsk] = useState<{ n: number; key: string | null }>({ n: 0, key: null })
  const [seenRound, setSeenRound] = useState(round)
  if (round !== seenRound) {
    setSeenRound(round)
    setAsk((held) => ({ n: held.n + 1, key }))
  }
  const pickRef = useRef(pick)
  useEffect(() => {
    pickRef.current = pick
  })
  const queryRef = useRef(query)
  useEffect(() => {
    queryRef.current = query
  })

  const read = useCallback(
    async (page: number, fresh: boolean, bypass: boolean, signal?: AbortSignal) => {
      if (path === null) return
      setState((held) => ({ ...held, loading: true, error: undefined }))
      try {
        const answer = await get<P>(
          path,
          { ...queryRef.current, page, ...(bypass ? { refresh: 1 } : {}) },
          signal,
        )
        const items = pickRef.current(answer)
        // A later page (Show more, which no change of list aborts) belongs
        // to the list it was asked for: landing after the reader moved to
        // another (a workflow, a state chip), it was added under the old key
        // to the new list's rows, and the new list read as loading for good.
        setState((held) =>
          !fresh && held.key !== key
            ? held
            : {
                key,
                items: fresh ? items : [...held.items, ...items],
                page,
                hasMore: answer.hasMore,
                loading: false,
                last: answer,
                bypassed: bypass,
                // A page more under a last reading adds to it; only the first
                // page read again makes the rows current.
                stale: fresh ? undefined : held.stale,
              },
        )
      } catch (error) {
        if (signal?.aborted) return
        // A first page that failed leaves nothing of the list before it: its
        // total and its notices were another filter's. The same list read
        // again keeps its rows where it was asked to.
        setState((held) =>
          !fresh && held.key !== key
            ? held
            : fresh && keepRows && held.key === key && held.items.length > 0
              ? { ...held, loading: false, stale: error as Error }
              : {
                  ...held,
                  key,
                  items: fresh ? [] : held.items,
                  last: fresh ? undefined : held.last,
                  bypassed: fresh ? false : held.bypassed,
                  loading: false,
                  error: error as Error,
                  stale: fresh ? undefined : held.stale,
                },
        )
      }
    },
    [path, key, keepRows],
  )

  const bypass = kept && ask.n > 0 && ask.key === key
  useEffect(() => {
    if (path === null) return
    const controller = new AbortController()
    // Shared and remembered like a poll's read, and one asked for again is never
    // answered by a request from before it was.
    readerSignal(controller.signal, { size: 0, since: ask.n > 0 ? nextStep() : undefined })
    void read(1, true, bypass, controller.signal)
    return () => controller.abort()
  }, [read, path, ask, bypass])

  const remembered = useMemo(
    () => {
      if (path === null) return undefined
      const last = recall((signal) => get<P>(path, { ...query, page: 1 }, signal), []).data
      return last && { last, items: pick(last) }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is the path and the query, by value
    [key],
  )
  // Until this list has answered: what it said the last time it was open.
  const waiting = !(state.key === key && (state.page > 0 || state.error)) && remembered
  if (waiting)
    return {
      items: waiting.items,
      page: 1,
      hasMore: waiting.last.hasMore,
      loading: true,
      error: undefined,
      stale: undefined,
      last: waiting.last,
      more: () => {},
      reload: () => setAsk((held) => ({ n: held.n + 1, key })),
    }
  const current = state.key === key
  return {
    items: current ? state.items : [],
    /** How many pages are shown: more than one once the reader asked for more. */
    page: current ? state.page : 0,
    hasMore: current && state.hasMore,
    loading: state.loading || !current,
    error: current ? state.error : undefined,
    /** The read again that failed, while the rows drawn are the last reading (`keepRows`). */
    stale: current ? state.stale : undefined,
    last: current ? state.last : undefined,
    more: () => void read(state.page + 1, false, kept && Boolean(state.bypassed)),
    reload: () => setAsk((held) => ({ n: held.n + 1, key })),
  }
}

/** **Show more** under a list GitHub has more of, held in place while the next page is read. */
export function ShowMore({
  pages,
  label = "Show more",
}: {
  pages: { hasMore: boolean; loading: boolean; more: () => void; items: unknown[] }
  label?: string
}) {
  if (!pages.hasMore) return null
  return (
    <div className="flex justify-center pt-3">
      <Button
        size="sm"
        variant="outline"
        pending={pages.loading && pages.items.length > 0}
        onClick={pages.more}
      >
        {label}
      </Button>
    </div>
  )
}
