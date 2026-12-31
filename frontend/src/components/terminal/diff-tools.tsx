"use client"

import { plural } from "@/lib/format"
import { useCallback, useMemo, useState } from "react"
import { CheckCircle, ChevronDoubleDown, ChevronDoubleUp, ChevronDown } from "@/components/icons"
import { get } from "@/lib/api"
import { cn } from "@/lib/utils"
import { splitDiff, type FileDiff } from "@/lib/diff-files"
import type { GitFileChange, GitStatus } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { DiffView } from "@/components/diff-view"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { IconAction } from "@/components/icon-action"

/** More untracked files than this are listed without their contents. */
const UNTRACKED_READ = 20
/** A file whose diff is longer than this starts folded. */
const LONG = 160

type Section = {
  change: GitFileChange
  staged?: FileDiff
  unstaged?: FileDiff
}

/**
 * The work in the repository the shell is in, as its diff.
 *
 * *What have I changed?* is answered by reading the change, not by operating
 * on it, so nothing here stages or commits — the Git page is that client. It
 * is the changed files, each with its status and its line counts, and each
 * diff under its name, folded where it is long. The staged and the unstaged
 * halves of a file are both shown, because both are the work.
 *
 * The file list is the status the panel already polls for the tree's badges;
 * the diffs are read again whenever that list changes, as two requests for
 * the whole tree plus one per untracked file, which git has no whole-tree
 * diff for.
 */
export function DiffTools({
  active,
  repoPath,
  status,
}: {
  active: boolean
  repoPath: string
  status: { data?: GitStatus | null; loading: boolean; error?: Error }
}) {
  const files = useMemo(() => status.data?.files ?? [], [status.data])
  // Read the diffs again when what changed changes, not on a timer of their
  // own: the status poll is the clock.
  const signature = files.map((f) => `${f.index}${f.worktree}${f.path}`).join("|")

  const fetchDiffs = useCallback(
    async (signal: AbortSignal) => {
      const path = repoPath
      const untracked = files.filter((f) => f.label === "untracked").slice(0, UNTRACKED_READ)
      const [unstaged, staged, added] = await Promise.all([
        get<{ diff: string }>("/git/diff", { path }, signal),
        get<{ diff: string }>("/git/diff", { path, staged: "true" }, signal),
        Promise.all(
          untracked.map((f) => get<{ diff: string }>("/git/diff", { path, file: f.path }, signal)),
        ),
      ])
      return {
        unstaged: [...splitDiff(unstaged.diff), ...added.flatMap((d) => splitDiff(d.diff))],
        staged: splitDiff(staged.diff),
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature stands in for the list's contents
    [repoPath, signature],
  )
  const diffs = usePoll(fetchDiffs, 0, [repoPath, signature], { enabled: active })

  const sections = useMemo<Section[]>(
    () =>
      files.map((change) => ({
        change,
        staged: diffs.data?.staged.find((d) => d.path === change.path),
        unstaged: diffs.data?.unstaged.find((d) => d.path === change.path),
      })),
    [files, diffs.data],
  )
  const totals = sections.reduce(
    (sum, s) => ({
      additions: sum.additions + (s.staged?.additions ?? 0) + (s.unstaged?.additions ?? 0),
      deletions: sum.deletions + (s.staged?.deletions ?? 0) + (s.unstaged?.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  )
  // Folded is the exception, so the set holds what the reader turned from
  // its default rather than every section's state.
  const [flipped, setFlipped] = useState<Set<string>>(new Set())
  const [allOpen, setAllOpen] = useState<boolean | null>(null)
  const isOpen = (s: Section) => {
    const lines =
      (s.staged?.body.split("\n").length ?? 0) + (s.unstaged?.body.split("\n").length ?? 0)
    const base = allOpen ?? (lines <= LONG && sections.length <= 12)
    return flipped.has(s.change.path) ? !base : base
  }
  const toggle = (path: string) =>
    setFlipped((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  const setAll = (open: boolean) => {
    setAllOpen(open)
    setFlipped(new Set())
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {files.length === 0 ? (
        status.loading && !status.data ? (
          <LoadingRows className="p-3" rows={4} />
        ) : (
          <EmptyState
            className="m-3"
            icon={CheckCircle}
            title="Nothing changed"
            description="The working tree matches the last commit."
          />
        )
      ) : (
        <>
          <div className="flex min-h-9 shrink-0 items-center gap-3 px-3 pointer-coarse:py-2">
            <span className="numeric text-xs text-foreground">{plural(files.length, "file")}</span>
            <span className="numeric text-xs font-medium text-success">+{totals.additions}</span>
            <span className="numeric text-xs font-medium text-destructive">
              −{totals.deletions}
            </span>
            <span className="flex-1" />
            <IconAction label="Unfold every file" className="size-7" onClick={() => setAll(true)}>
              <ChevronDoubleDown />
            </IconAction>
            <IconAction
              label="Fold every file"
              className="size-7 pointer-coarse:ml-1"
              onClick={() => setAll(false)}
            >
              <ChevronDoubleUp />
            </IconAction>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {diffs.error && !diffs.data && <ErrorState error={diffs.error} className="m-3" />}
            <ul aria-label="Changed files" className="divide-y divide-hairline">
              {sections.map((section) => (
                <FileSection
                  key={section.change.path}
                  section={section}
                  open={isOpen(section)}
                  loading={!diffs.data}
                  onToggle={() => toggle(section.change.path)}
                />
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  )
}

/** The letter git would print, in the colour of what it means. */
function statusLetter(change: GitFileChange) {
  if (change.label === "untracked") return "U"
  const letter = change.index.trim() || change.worktree.trim() || "M"
  return letter
}

const LETTER: Record<string, string> = {
  M: "text-warning",
  A: "text-success",
  U: "text-success",
  D: "text-destructive",
  R: "text-tag-cyan",
  C: "text-tag-cyan",
}

function FileSection({
  section,
  open,
  loading,
  onToggle,
}: {
  section: Section
  open: boolean
  loading: boolean
  onToggle: () => void
}) {
  const { change, staged, unstaged } = section
  const letter = statusLetter(change)
  const slash = change.path.lastIndexOf("/")
  const dir = slash >= 0 ? change.path.slice(0, slash + 1) : ""
  const name = change.path.slice(slash + 1)
  const additions = (staged?.additions ?? 0) + (unstaged?.additions ?? 0)
  const deletions = (staged?.deletions ?? 0) + (unstaged?.deletions ?? 0)
  const both = Boolean(staged && unstaged)

  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        title={change.from ? `${change.from} → ${change.path}` : change.path}
        className="sticky top-0 z-raised flex w-full min-w-0 items-center gap-2 bg-card px-3 py-1.5 text-left focus-ring-inset transition-colors hover:bg-row-hover pointer-coarse:min-h-11"
      >
        <ChevronDown
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            !open && "-rotate-90",
          )}
        />
        <span
          className={cn(
            "w-3 shrink-0 font-id text-xs font-semibold",
            LETTER[letter] ?? "text-muted-foreground",
          )}
        >
          {letter}
        </span>
        <span className="min-w-0 flex-1 truncate font-id text-xs">
          <span className="text-muted-foreground">{dir}</span>
          <span className={cn("text-foreground", letter === "D" && "line-through")}>{name}</span>
        </span>
        {(additions > 0 || deletions > 0) && (
          <span className="numeric flex shrink-0 gap-1.5 text-hint font-medium">
            {additions > 0 && <span className="text-success">+{additions}</span>}
            {deletions > 0 && <span className="text-destructive">−{deletions}</span>}
          </span>
        )}
      </button>
      {open && (
        // Its own stack, so a diff's pinned line numbers pass under the row that is
        // pinned above them.
        <div className="isolate min-w-0 bg-surface-sunken">
          {loading ? (
            <LoadingRows className="p-3" rows={3} />
          ) : !staged && !unstaged ? (
            <p className="px-3 py-2 text-hint text-muted-foreground">
              {change.label === "untracked"
                ? "A new file — open it from Files to read it."
                : "No textual change (a binary file, or a mode change)."}
            </p>
          ) : (
            <>
              {staged && (
                <Half label={both ? "Staged" : undefined}>
                  <DiffView body={staged.body} singleFile lineNumbers />
                </Half>
              )}
              {unstaged && (
                <Half label={both ? "Not staged" : undefined}>
                  <DiffView body={unstaged.body} singleFile lineNumbers />
                </Half>
              )}
            </>
          )}
        </div>
      )}
    </li>
  )
}

function Half({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      {label && <p className="eyebrow px-3 pt-2 pb-1">{label}</p>}
      {children}
    </div>
  )
}
