"use client"

import { forwardRef, useEffect, useId, useRef, useState } from "react"
import { AnimatePresence, motion, useIsPresent } from "@/lib/motion-library"
import { useReducedMotion } from "@/components/shell/motion-pause"
import { IconAction } from "@/components/icon-action"
import { CornerDownLeft, Cross, FolderOpen, MagnifyingGlass } from "@/components/icons"
import { get } from "@/lib/api"
import { bytes, grouped, plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { FileEntry, FileFindResult, FilePlaces } from "@/lib/types"
import { indexAge, type FindSource } from "@/components/files/trash"
import { Segments } from "@/components/segments"
import { Checkbox } from "@/components/ui/checkbox"
import { ErrorState } from "@/components/state"
import { Spinner } from "@/components/loading"
import { FileIcon } from "@/components/file-icon"
import { PaletteCancel, PaletteModal } from "@/components/modal"
import { PaneFooter } from "@/components/panel"
import { ViewTabs } from "@/components/tabs"
import {
  hitLocation,
  localFileMatches,
  mergeFileMatches,
  searchScopes,
  type FileSearchHit,
  type SearchScope,
} from "./search"
import { scopedName, type ScopeRoot } from "./scope"

export type FileSearchMode = "names" | "content"

export function QuickOpen({
  open,
  onOpenChange,
  root,
  places,
  entries = [],
  initialMode = "names",
  within,
  onOpenPath,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  root: string
  places?: FilePlaces
  /** The one place an embedded manager is held in: search goes no wider. */
  within?: ScopeRoot
  entries?: FileEntry[]
  initialMode?: FileSearchMode
  onOpenPath: (path: string, isDir: boolean, line?: number) => void
}) {
  return (
    <PaletteModal
      open={open}
      onOpenChange={onOpenChange}
      label="Find files"
      description="Find a file or folder by name, or search file contents. Arrow keys select, Enter opens."
      className="@container/finder flex h-[min(34rem,calc(var(--overlay-height,100svh)-2rem))] flex-col"
    >
      <SearchBody
        root={root}
        places={places}
        entries={entries}
        initialMode={initialMode}
        within={within}
        onChoose={(hit) => {
          onOpenChange(false)
          onOpenPath(hit.path, hit.isDir, hit.line)
        }}
      />
    </PaletteModal>
  )
}

function SearchBody({
  root,
  places,
  entries,
  initialMode,
  within,
  onChoose,
}: {
  root: string
  places?: FilePlaces
  entries: FileEntry[]
  initialMode: FileSearchMode
  within?: ScopeRoot
  onChoose: (hit: FileSearchHit) => void
}) {
  const [query, setQuery] = useState("")
  const [mode, setMode] = useState(initialMode)
  const [hidden, setHidden] = useState(false)
  const [scopeKey, setScopeKey] = useState<SearchScope["key"]>("folder")
  const [regex, setRegex] = useState(false)
  const [matchCase, setMatchCase] = useState(false)
  const [run, setRun] = useState(0)
  const [selected, setSelected] = useState<string>()
  const [pending, setPending] = useState<string>()
  const [answer, setAnswer] = useState<
    {
      key: string
      hits: FileSearchHit[]
      truncated?: boolean
      total?: number
      elapsedMs?: number
      unreadable?: number
      error?: Error
    } & FindSource
  >()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const reduced = useReducedMotion()
  const hitId = (hit: FileSearchHit) =>
    id + "-" + encodeURIComponent(hit.path + ":" + (hit.line ?? 0))
  const scopes = searchScopes(root, places, within)
  const chosen = scopes.find((s) => s.key === scopeKey) ?? scopes[0]
  const scope = chosen.path
  const trimmed = query.trim()
  const ready = trimmed.length >= (mode === "names" ? 2 : 1)
  const key = JSON.stringify([scope, trimmed, mode, hidden, regex, matchCase, run])
  const current = answer?.key === key ? answer : undefined
  const busy = ready && (!current || pending === key)
  const local =
    mode === "names" && scope === root
      ? localFileMatches(
          entries.filter((e) => hidden || !e.name.startsWith(".")),
          query,
        )
      : []
  const hits =
    mode === "names" ? mergeFileMatches(local, current?.hits ?? []) : (current?.hits ?? [])
  const cursor = Math.max(
    0,
    hits.findIndex((hit) => hit.path + ":" + (hit.line ?? 0) === selected),
  )

  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    const timer = setTimeout(
      async () => {
        setPending(key)
        try {
          if (mode === "names") {
            const result = await get<FileFindResult & FindSource>(
              "/files/find",
              {
                path: scope,
                q: trimmed,
                hidden,
                limit: 60,
                // The folder on screen is walked live beside the index's answer.
                here: root,
              },
              controller.signal,
            )
            if (!controller.signal.aborted) setAnswer({ key, ...result })
          } else {
            const result = await get<{
              hits: FileSearchHit[]
              truncated: boolean
              elapsedMs: number
              unreadable: number
            }>(
              "/files/search",
              {
                path: scope,
                q: trimmed,
                content: true,
                regex,
                ignoreCase: !matchCase,
                hidden,
                limit: 200,
                detailed: true,
              },
              controller.signal,
            )
            if (!controller.signal.aborted) setAnswer({ key, ...result })
          }
        } catch (error) {
          if (!controller.signal.aborted) setAnswer({ key, hits: [], error: error as Error })
        } finally {
          if (!controller.signal.aborted) setPending(undefined)
        }
      },
      run ? 0 : mode === "names" ? 130 : 400,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key, matchCase, mode, ready, regex, hidden, root, run, scope, trimmed])

  useEffect(() => {
    list.current
      ?.querySelector(':not([inert]) > [aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" })
  }, [cursor, hits.length])

  return (
    // A landscape keyboard can leave less room than the controls and one hit.
    // In that case the footer must still be reachable below the results.
    <div className="flex min-h-0 min-w-0 flex-1 flex-col @max-3xs/finder:overflow-y-auto pointer-coarse:overflow-y-auto">
      <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 @max-3xs/finder:grid @max-3xs/finder:grid-cols-start-main-end @max-3xs/finder:gap-0 @max-3xs/finder:px-1">
        <MagnifyingGlass aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={input}
          autoFocus
          role="combobox"
          aria-label={mode === "names" ? "Find by name" : "Search file contents"}
          aria-expanded
          aria-autocomplete="list"
          aria-controls={id + "-results"}
          aria-activedescendant={hits[cursor] ? hitId(hits[cursor]) : undefined}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setRun(0)
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault()
              const next =
                (cursor + (event.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length
              if (hits[next]) setSelected(hits[next].path + ":" + (hits[next].line ?? 0))
            } else if (event.key === "Enter") {
              event.preventDefault()
              if (hits[cursor]) onChoose(hits[cursor])
              else if (ready) setRun((v) => v + 1)
            }
          }}
          placeholder={mode === "names" ? "Find a file or folder…" : "Find text inside files…"}
          spellCheck={false}
          // eslint-disable-next-line design-system/tokens -- the palette's search box: the caret is its focus mark, as in every palette
          className="h-12 min-w-0 flex-1 border-0 bg-transparent text-body shadow-none outline-none placeholder:text-muted-foreground max-sm:text-base @max-3xs/finder:col-span-2 @max-3xs/finder:pl-1 pointer-coarse:text-base"
        />
        <span className="flex size-4 shrink-0 items-center justify-center">
          {busy && <Spinner className="size-4 text-muted-foreground" />}
        </span>
        <span className="grid size-6 shrink-0 place-items-center max-sm:size-11 @max-3xs/finder:justify-self-center pointer-coarse:size-11">
          {query && (
            <IconAction
              variant="ghost"
              size="icon-xs"
              className="[&_svg:not([class*='size-'])]:size-3"
              label="Clear search"
              onClick={() => {
                setQuery("")
                input.current?.focus()
              }}
            >
              <Cross />
            </IconAction>
          )}
        </span>
        <PaletteCancel />
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline px-3 @max-3xs/finder:flex-wrap @max-3xs/finder:gap-y-0 @max-3xs/finder:px-1">
        <ViewTabs
          mode="buttons"
          size="sm"
          label="Search mode"
          className="flex gap-3"
          value={mode}
          onValueChange={(next) => {
            setMode(next)
            setRun(0)
            input.current?.focus()
          }}
          views={(["names", "content"] as const).map((value) => ({
            key: value,
            label: value === "names" ? "Names" : "Contents",
          }))}
        />
        {mode === "content" && (
          <div className="flex items-center gap-1">
            <IconAction
              size="icon-xs"
              className="pointer-coarse:size-11 [&_svg:not([class*='size-'])]:size-3"
              label="Match case"
              aria-pressed={matchCase}
              onClick={() => setMatchCase((v) => !v)}
            >
              Aa
            </IconAction>
            <IconAction
              size="icon-xs"
              className="pointer-coarse:size-11 [&_svg:not([class*='size-'])]:size-3"
              label="Regular expression"
              aria-pressed={regex}
              onClick={() => setRegex((v) => !v)}
            >
              .*
            </IconAction>
          </div>
        )}
      </div>

      <div
        ref={list}
        id={id + "-results"}
        role="listbox"
        aria-label="Search results"
        aria-busy={busy}
        className="min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto p-1 @max-3xs/finder:min-h-16 pointer-coarse:min-h-16"
      >
        <div className="relative min-h-full">
          <AnimatePresence initial={false} mode="popLayout">
            {current?.error && (
              <ResultTransition key="error" reduced={reduced}>
                <ErrorState
                  error={current.error}
                  onRetry={() => setRun((v) => v + 1)}
                  className="m-3"
                />
              </ResultTransition>
            )}
            {hits.map((hit, i) => (
              <ResultTransition key={hit.path + ":" + (hit.line ?? 0)} reduced={reduced}>
                <button
                  id={hitId(hit)}
                  type="button"
                  role="option"
                  aria-selected={i === cursor}
                  tabIndex={-1}
                  className={cn(
                    "flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors pointer-coarse:min-h-11",
                    i === cursor ? "bg-accent text-accent-foreground" : "hover:bg-menu-hover",
                  )}
                  onMouseMove={() => setSelected(hit.path + ":" + (hit.line ?? 0))}
                  onClick={() => onChoose(hit)}
                >
                  <FileIcon
                    entry={{ ...hit, isSymlink: false }}
                    className="mt-0.5 size-6 shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body">
                      <Highlighted text={hit.name} matches={hit.matches} />
                    </span>
                    <span
                      className="block truncate font-id text-hint text-muted-foreground"
                      title={hit.path}
                    >
                      {within
                        ? scopedName(hit.path.slice(0, hit.path.lastIndexOf("/")) || "/", within)
                        : hitLocation(hit.path, scope)}
                    </span>
                    {hit.snippet && (
                      <span className="mt-1 block truncate font-mono text-body text-muted-foreground">
                        <Snippet
                          text={hit.snippet}
                          ranges={hit.ranges}
                          query={trimmed}
                          regex={regex}
                          matchCase={matchCase}
                        />
                      </span>
                    )}
                  </span>
                  <span className="numeric shrink-0 pt-0.5 text-hint text-muted-foreground">
                    {hit.line
                      ? `Line ${hit.line}`
                      : hit.isDir
                        ? "Folder"
                        : hit.size === undefined
                          ? ""
                          : bytes(hit.size)}
                  </span>
                </button>
              </ResultTransition>
            ))}
            {!current?.error && hits.length === 0 && (
              <ResultTransition
                key={busy ? "busy" : ready ? "empty" : "prompt"}
                reduced={reduced}
                className="absolute inset-0"
              >
                <div className="flex min-h-full flex-col items-center justify-center gap-2 px-5 text-center text-body wrap-anywhere text-muted-foreground">
                  {busy ? (
                    <>
                      <Spinner className="size-5" />
                      <span>Searching {chosen.label.toLowerCase()}…</span>
                    </>
                  ) : ready ? (
                    <>
                      <span className="font-medium text-foreground">
                        No matches for “{trimmed}”
                      </span>
                      <span>
                        Try fewer words, include hidden files, or search a wider place below.
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-foreground">
                        {mode === "names" ? "Find your next file" : "Search inside your files"}
                      </span>
                      <span>
                        {mode === "names"
                          ? "Type a few letters of its name or path."
                          : "Type text or a regular expression to find matching lines."}
                      </span>
                    </>
                  )}
                </div>
              </ResultTransition>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* One line on a wide screen, two on a phone, and the same lines in
          every state: what changes as results arrive is text inside a cell,
          never a row appearing under the others. */}
      <PaneFooter className="grid grid-cols-main-end gap-x-4 gap-y-1.5 px-3 py-2 text-hint text-muted-foreground sm:grid-cols-[minmax(0,1fr)_auto_auto] pointer-coarse:gap-y-0 pointer-coarse:px-4 pointer-coarse:py-1 sm:pointer-coarse:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_auto]">
        <div className="col-span-full flex min-w-0 items-center gap-2 sm:col-span-1 pointer-coarse:min-h-11">
          {scopes.length > 1 && (
            <Segments
              activation="manual"
              label="Search in"
              size="inline"
              value={chosen.key}
              onChange={(value) => {
                setScopeKey(value)
                setRun(0)
                input.current?.focus()
              }}
              className="min-w-0 shrink-0 @max-3xs/finder:max-w-[calc(100%_-_--spacing(7))] pointer-coarse:max-w-[calc(100%_-_--spacing(7))] [&_[data-slot=toggle-group-item]]:shrink"
              options={scopes.map(({ key, path, label }) => ({
                value: key,
                label: (
                  <span className="truncate text-hint" title={path}>
                    {label}
                  </span>
                ),
              }))}
            />
          )}
          <span className="flex min-w-0 items-center gap-1.5">
            <FolderOpen aria-hidden className="size-3 shrink-0" />
            <span className="min-w-0 truncate font-id" title={scope}>
              {scope}
            </span>
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <label className="flex shrink-0 items-center gap-1.5 pointer-coarse:min-h-11">
            <Checkbox checked={hidden} onCheckedChange={(v) => setHidden(v === true)} />
            Hidden files
          </label>
          <span
            role="status"
            aria-live="polite"
            className="flex min-w-0 items-center gap-1.5"
            title={
              current?.unreadable ? `${current.unreadable} entries could not be read.` : undefined
            }
          >
            <span className={cn("truncate", current?.truncated && "text-warning")}>
              {current?.truncated
                ? "Partial results"
                : busy
                  ? "Searching…"
                  : current?.total && current.total > hits.length
                    ? `Best ${hits.length} of ${grouped(current.total)}`
                    : trimmed
                      ? plural(
                          hits.length,
                          mode === "content" ? "match" : "result",
                          mode === "content" ? "matches" : undefined,
                        )
                      : ""}
            </span>
            {mode === "names" && !busy && indexAge(current) && (
              <span className="shrink-0 text-muted-foreground pointer-coarse:shrink pointer-coarse:truncate">
                · {indexAge(current)}
              </span>
            )}
            {!!current?.unreadable && (
              <span className="truncate text-warning">
                · {current.unreadable} entries could not be read
              </span>
            )}
          </span>
        </div>
        <span className="flex items-center gap-1 justify-self-end">
          <CornerDownLeft aria-hidden className="size-3" />
          Open
        </span>
      </PaneFooter>
    </div>
  )
}

// Exiting rows keep their pixels for the fade, but immediately leave keyboard
// and screen-reader navigation so an old search can never be opened.
const ResultTransition = forwardRef<
  HTMLDivElement,
  { children: React.ReactNode; reduced: boolean | null; className?: string }
>(function ResultTransition({ children, reduced, className }, ref) {
  const present = useIsPresent()
  return (
    <motion.div
      ref={ref}
      data-search-result=""
      inert={!present}
      aria-hidden={!present || undefined}
      layout={reduced ? false : "position"}
      initial={reduced ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.1 } }}
      transition={{ duration: reduced ? 0 : 0.16, ease: "easeOut" }}
      className={className}
    >
      {children}
    </motion.div>
  )
})

function Highlighted({ text, matches }: { text: string; matches?: number[] }) {
  const positions = new Set(matches)
  let offset = 0
  return (
    <>
      {Array.from(text).map((char) => {
        const index = offset
        offset += char.length
        return positions.has(index) ? (
          <b key={index} className="font-semibold text-brand">
            {char}
          </b>
        ) : (
          <span key={index}>{char}</span>
        )
      })}
    </>
  )
}

function Snippet({
  text,
  query,
  regex,
  matchCase,
  ranges,
}: {
  text: string
  query: string
  regex: boolean
  matchCase: boolean
  ranges?: [number, number][]
}) {
  if (ranges?.length) {
    const parts: React.ReactNode[] = []
    let offset = 0
    ranges.forEach(([start, end], index) => {
      parts.push(<span key={"plain" + index}>{text.slice(offset, start)}</span>)
      parts.push(
        <mark key={"match" + index} className="bg-wash-brand text-brand">
          {text.slice(start, end)}
        </mark>,
      )
      offset = end
    })
    parts.push(<span key="end">{text.slice(offset)}</span>)
    return <>{parts}</>
  }
  if (regex || !query) return <>{text}</>
  const index = (matchCase ? text : text.toLocaleLowerCase()).indexOf(
    matchCase ? query : query.toLocaleLowerCase(),
  )
  if (index < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, index)}
      <mark className="bg-wash-brand text-brand">{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  )
}
