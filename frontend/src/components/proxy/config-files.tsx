"use client"

import { useMemo } from "react"
import { FileText, Warning } from "@/components/icons"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { ProxyConfigEntry, ProxyConfigFiles } from "@/lib/types"
import { useSessionState } from "@/lib/view-state"
import { SearchInput } from "@/components/search-input"
import { ListToolbar } from "@/components/toolbar"
import { ChoiceList, ChoiceRow, GroupRule } from "@/components/choice-row"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { EmptyNote, EmptyState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Select, SelectItem } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { ConfigFolderPicker } from "@/components/proxy/config-reach"
import { openableFile } from "@/components/proxy/engine-lifecycle"
import {
  editorPath,
  entryNote,
  entryTags,
  FILTER_LABEL,
  filterCounts,
  groupByFolder,
  readState,
  relativePath,
  visibleFiles,
  type FileFilter,
} from "@/components/proxy/config-tree"

const FILTERS: FileFilter[] = ["all", "read", "unread", "managed", "hand"]

/**
 * The nginx directory as a tree: a run of files per folder, the directory's
 * own first, each saying whether nginx reads it and through which include,
 * whether the dashboard wrote it, and opening it in the config editor. A
 * password file is named and never opened; a link opens the file it points
 * at, and one that points outside the directory or at nothing opens nothing.
 *
 * One column of rows, as every other list in the area: a two-column grid of
 * cards left half a row empty under every folder of one or three files, and
 * a file that opens nothing says so at its end rather than wearing the card
 * of one that does.
 */
export function ConfigFilesView({
  tree,
  admin,
  onOpen,
}: {
  tree: ProxyConfigFiles
  admin: boolean
  onOpen: (path: string, line?: number) => void
}) {
  const [query, setQuery] = useSessionState("proxy.config.query", "")
  const [folder, setFolder] = useSessionState<string | null>("proxy.config.folder", null)
  const folders = useMemo(() => groupByFolder(tree.files, tree.root), [tree.files, tree.root])
  const selected = folders.find((group) => group.folder === folder)
  const entries = selected?.entries ?? tree.files
  const [filter, setFilter] = useSessionState<FileFilter>("proxy.config.filter", "all")
  const counts = useMemo(() => filterCounts(entries), [entries])
  // A remembered filter with nothing under it any more shows every file
  // rather than an empty list with no chip lit to explain it.
  const active = filter !== "all" && counts[filter] === 0 ? "all" : filter
  const choices = FILTERS.filter((key) => key === "all" || counts[key] > 0)
  const groups = useMemo(
    () => groupByFolder(visibleFiles(entries, tree.root, active, query), tree.root),
    [entries, tree.root, active, query],
  )
  const problem = tree.problem
  const problemFile = problem?.file

  return (
    <div className="min-w-0 space-y-5">
      {problem && (
        <Notice tone="warning" icon={Warning} title="Not every include can be followed">
          <div className="space-y-2">
            <p>
              {problemFile && (
                <span className="font-id wrap-anywhere">
                  {relativePath(problemFile, tree.root)}
                  {problem.line ? `:${problem.line}` : ""}
                </span>
              )}
              {problemFile && ": "}
              {problem.message}.
              {problemFile &&
                !tree.includesKnown &&
                " Files only it would include show as not known until it can be read."}
            </p>
            {problemFile && openableFile(problemFile, [tree.root]) && (
              <Button size="xs" variant="outline" onClick={() => onOpen(problemFile, problem.line)}>
                {problem.line ? `Open at line ${problem.line}` : "Open file"}
              </Button>
            )}
          </div>
        </Notice>
      )}

      {tree.files.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No configuration files"
          description={`Nothing is in ${tree.root} to read.`}
        />
      ) : (
        <>
          <ListToolbar
            className="@container/files [&>div:nth-child(2)]:@max-xs/files:basis-full"
            search={
              <SearchInput
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a file"
                clearable
                containerClassName="min-w-0 flex-[1_1_9rem] max-sm:basis-36 @xs/files:max-w-80"
                aria-label="Search files"
              />
            }
            sort={
              <ConfigFolderPicker
                tree={tree}
                groups={folders}
                folder={selected?.folder ?? null}
                onFolder={setFolder}
              />
            }
            chips={
              <>
                <div className="@xl/files:hidden">
                  <Select
                    value={active}
                    onValueChange={(value) => setFilter(value as FileFilter)}
                    aria-label="Filter entries"
                    size="sm"
                    className="w-full"
                  >
                    {choices.map((key) => (
                      <SelectItem key={key} value={key}>
                        {FILTER_LABEL[key]} · {plural(counts[key], "entry", "entries")}
                      </SelectItem>
                    ))}
                  </Select>
                </div>
                <ChipStrip className="hidden @xl/files:flex">
                  {choices.map((key) => (
                    <FilterChip key={key} selected={active === key} onClick={() => setFilter(key)}>
                      {FILTER_LABEL[key]}
                      <ChipCount>{counts[key]}</ChipCount>
                    </FilterChip>
                  ))}
                </ChipStrip>
              </>
            }
          />

          {groups.length === 0 ? (
            <EmptyNote>
              No files match.{" "}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setFilter("all")
                  setFolder(null)
                  setQuery("")
                }}
              >
                Reset filters
              </Button>
            </EmptyNote>
          ) : (
            groups.map((group) => {
              const where = group.folder ? `${group.folder}/` : tree.root
              return (
                <section key={group.folder} className="min-w-0 space-y-2">
                  <GroupRule
                    label={group.folder || "nginx directory"}
                    count={group.entries.length}
                    detail={group.folder ? undefined : tree.root}
                  />
                  <ChoiceList aria-label={`Files in ${where}`}>
                    {group.entries.map((entry) => (
                      <FileRow
                        key={entry.path}
                        entry={entry}
                        root={tree.root}
                        includesKnown={tree.includesKnown}
                        admin={admin}
                        onOpen={onOpen}
                      />
                    ))}
                  </ChoiceList>
                </section>
              )
            })
          )}
          {tree.truncated && (
            <p className="text-hint text-muted-foreground">
              Showing the first {tree.files.length.toLocaleString()} files; the directory holds
              more.
            </p>
          )}
        </>
      )}
    </div>
  )
}

function FileRow({
  entry,
  root,
  includesKnown,
  admin,
  onOpen,
}: {
  entry: ProxyConfigEntry
  root: string
  includesKnown: boolean
  admin: boolean
  onOpen: (path: string) => void
}) {
  const open = editorPath(entry)
  // A password file is read by nginx's workers on a request, never through
  // an include, so "not read" would be untrue of it.
  const state = entry.protected ? undefined : readState(entry, includesKnown)
  return (
    <ChoiceRow
      disabled={!open}
      onSelect={open ? () => onOpen(open) : undefined}
      verb={`${admin ? "Edit" : "View"} ${relativePath(entry.path, root)}`}
      className="min-h-0 gap-3 px-3 py-2.5"
      title={<span className="font-id">{entry.path.split("/").pop()}</span>}
      description={entryNote(entry, root, bytes, (iso) => relativeTime(iso))}
      trailing={
        <>
          {entryTags(entry).map((tag) => (
            <Tag key={tag.label} tone={tag.tone}>
              {tag.label}
            </Tag>
          ))}
          {state && <Status tone={state.tone} label={state.label} />}
          {/* An inert row says it is: a password file is never opened here,
              and a link to outside the directory or to nothing opens nothing. */}
          {!open && (
            <span className="text-hint text-muted-foreground max-sm:hidden">
              {entry.protected ? "hidden" : "not opened here"}
            </span>
          )}
        </>
      }
    />
  )
}
