"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import {
  ChevronDown,
  ChevronRight,
  Filter,
  Key,
  Layers,
  Plus,
  RefreshClockwise,
} from "@/components/icons"
import { useBelow, useMediaQuery } from "@/lib/breakpoints"
import { bytes, grouped } from "@/lib/format"
import { LANES, hueFor } from "@/lib/hue"
import { useSessionState } from "@/lib/view-state"
import { cn } from "@/lib/utils"
import { IconAction } from "@/components/icon-action"
import { SearchInput } from "@/components/search-input"
import { rowChosen } from "@/components/row-list"
import { Pane, PaneFooter } from "@/components/panel"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { Spinner } from "@/components/loading"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Segments } from "@/components/segments"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu, type Verb } from "@/components/verbs"
import { redisKeys, redisTree } from "@/components/database/redis/api"
import {
  bytesId,
  bytesLabel,
  globEscape,
  hasGlob,
  sameBytes,
} from "@/components/database/redis/bytes"
import { DbPicker } from "@/components/database/redis/db-picker"
import { KIND_ORDER, KindMark, REDIS_KINDS, kindOf } from "@/components/database/redis/kinds"
import {
  ancestors,
  leafName,
  mergeKeys,
  mergeLevel,
  scanProgress,
  type KeyList,
  type TreeLevel,
} from "@/components/database/redis/keys/scan"
import { ttlShort, ttlWord } from "@/components/database/redis/ttl"
import type { RedisBytes, RedisKey, RedisTreeFolder } from "@/components/database/redis/types"
import { usePaged, type Paged } from "@/components/database/redis/use-paged"
import type { Redis } from "@/components/database/redis/use-redis"
import { useRovingRows } from "@/components/database/redis/use-roving-rows"
import { useRowWindow } from "@/components/database/redis/use-row-window"
import {
  RAIL_ACTION,
  RAIL_ROW,
  RAIL_ROW_PX,
  RailHead,
  RailNoMatch,
  RailSkeleton,
} from "@/components/database/workbench/rail"

/** How many namespaces of one level are drawn before the rest are asked for. */
const FOLDER_PAGE = 200

export type RailView = "tree" | "list"

/**
 * The walk of the keyspace's top level: its namespaces, its mix of types and
 * how far it got. The rail draws it as the tree; the pane beside it reads the
 * same walk as what the database is made of, so the keyspace is scanned once
 * for both.
 */
export function useKeyWalk(redis: Redis, epoch: number, enabled: boolean): Paged<TreeLevel> {
  const { id, target, scope, param } = redis
  const pattern = param("pattern")
  const type = param("type")
  return usePaged(
    {
      fetch: (cursor, signal) => redisTree(target, { prefix: "", pattern, type, cursor }, signal),
      merge: mergeLevel,
      next: (page) => (page.complete ? null : page.cursor),
    },
    `tree:${JSON.stringify([id, scope, pattern, type])}`,
    { epoch, enabled: enabled && scope !== undefined },
  )
}

/** What every row of the rail needs to know about the page around it. */
type RailContext = {
  redis: Redis
  saidBeside: boolean
  pattern: string
  type: string
  epoch: number
  selected: RedisBytes | undefined
  open: ReadonlySet<string>
  toggle: (prefix: RedisBytes) => void
  /** Open a namespace that is not open yet; one that is stays as it is. */
  unfold: (prefix: RedisBytes) => void
  onOpen: (key: RedisBytes) => void
  /** Narrow the rail to one namespace, as a flat list. */
  onNarrow: (pattern: string) => void
}

/**
 * The keys of one logical database: which one, narrowed by a pattern and a
 * type, as a tree of namespaces or a flat list.
 *
 * Nothing here asks the server for the keyspace whole. The tree is the
 * server's own walk grouped by `:` — a level is read when it is opened, and a
 * walk that stopped at its budget says how far it got and offers the rest.
 * The list follows the scan's cursor a page at a time. Both say what they
 * have seen against how many keys there are, because "no more rows" and
 * "not scanned yet" are different facts.
 */
export function KeyRail({
  redis,
  selected,
  epoch,
  view,
  onView: setView,
  root,
  onOpen,
  onRefresh,
  onNew,
  onBulk,
  saidBeside = false,
}: {
  redis: Redis
  selected: RedisBytes | undefined
  /** Raised to read the keys again: Refresh, and after a key is made, renamed or removed. */
  epoch: number
  /** How the keys are arranged; a tree only where the engine walks namespaces. */
  view: RailView
  onView: (view: RailView) => void
  /** The walk of the top level, which the page holds: the pane reads it too. */
  root: Paged<TreeLevel>
  onOpen: (key: RedisBytes) => void
  onRefresh: () => void
  onNew: () => void
  /** Open the bulk actions on the pattern and type the rail is narrowed to. */
  onBulk: () => void
  /** The pane beside says what is there, or that nothing is: the rail does not say it twice. */
  saidBeside?: boolean
}) {
  const { id, target, db, server, select, param, canWrite } = redis
  const pattern = param("pattern")
  const type = param("type")
  const tree = redis.engine.can("keyTree")
  const [opened, setOpened] = useSessionState<string[]>(
    `databases.${id}.redis.open.${redis.scope ?? "own"}`,
    [],
  )
  const open = useMemo(() => new Set(opened), [opened])
  const toggle = (prefix: RedisBytes) => {
    const key = bytesId(prefix)
    setOpened((held) => (held.includes(key) ? held.filter((p) => p !== key) : [...held, key]))
  }
  const unfold = (prefix: RedisBytes) => {
    const key = bytesId(prefix)
    setOpened((held) => (held.includes(key) ? held : [...held, key]))
  }

  // The tree follows the key that is open: a pasted link, a key reached from
  // the memory analysis, Back — each opens the namespaces the key sits under,
  // so the rail shows where it lives. Only when the key changes: a namespace
  // the reader folds afterwards stays folded.
  const followed = typeof selected === "string" ? selected : undefined
  useEffect(() => {
    if (followed === undefined) return
    const path = ancestors(followed).map((prefix) => bytesId(prefix))
    if (path.length === 0) return
    setOpened((held) => {
      const missing = path.filter((key) => !held.includes(key))
      return missing.length > 0 ? [...held, ...missing] : held
    })
    // By database too: the open namespaces are kept per database, and which
    // one a link without `db` means is learned a moment after it opens.
  }, [followed, redis.scope, setOpened])

  const scope = JSON.stringify([id, redis.scope, pattern, type])
  const list = usePaged(
    {
      // The cursor goes back as it came. It is the server's own unsigned
      // 64-bit number, and one read into a JavaScript number comes back as
      // another cursor.
      fetch: (cursor, signal) =>
        redisKeys(target, { pattern, type, cursor: cursor ?? "0" }, signal),
      merge: mergeKeys,
      next: (page) => (page.done ? null : page.cursor),
    },
    `list:${scope}`,
    { epoch, enabled: view === "list" && redis.scope !== undefined },
  )

  // The mix of types in the database, as the last unfiltered walk counted it:
  // a chip keeps its count while another one is pressed.
  const [mix, setMix] = useState<{ scope: string; types: Record<string, number> }>()
  const mixScope = JSON.stringify([id, redis.scope, pattern])
  if (!type && root.state && mix?.types !== root.state.types) {
    setMix({ scope: mixScope, types: root.state.types })
  }
  const counts = mix?.scope === mixScope ? mix.types : undefined

  const features = server.data?.features
  // JSON where the product has it and this server has it loaded.
  const kinds = KIND_ORDER.filter(
    (kind) => kind !== "json" || (redis.engine.can("json") && features?.json),
  )

  const context: RailContext = {
    redis,
    saidBeside,
    pattern,
    type,
    epoch,
    selected,
    open,
    toggle,
    unfold,
    onOpen,
    onNarrow: (next) => {
      select({ pattern: next })
      setView("list")
    },
  }

  const narrowed = Boolean(pattern && pattern !== "*") || Boolean(type)
  const verbs: Verb[] = [
    ...(canWrite && redis.engine.can("bulkKeys")
      ? [{ key: "bulk", label: "Bulk actions…", icon: Layers, run: onBulk }]
      : []),
    ...(view === "tree" && opened.length > 0
      ? [{ key: "collapse", label: "Collapse all", icon: ChevronRight, run: () => setOpened([]) }]
      : []),
  ]

  return (
    <Pane flush data-slot="redis-key-rail" className="min-w-0 flex-1">
      <RailHead className="max-sm:pr-3 max-sm:pointer-coarse:pr-3">
        {server.data ? (
          <DbPicker server={server.data} db={db} onChange={redis.setDb} fill />
        ) : (
          !server.error && <Skeleton className="h-7 w-20" />
        )}
        {/* The picker takes the head's room, as it does in every rail. A
            spacer beside it took half of that, and "db0" was cut to "d". It
            is drawn only where no picker is: while the server is read, and
            on a cluster node or a sentinel, which have no numbered databases. */}
        {!(server.data?.features.databases && db !== undefined) && (
          <span className="min-w-0 flex-1" />
        )}
        <IconAction
          label="Refresh the keys"
          className={RAIL_ACTION}
          onClick={onRefresh}
          disabled={root.reloading || list.reloading}
        >
          <RefreshClockwise />
        </IconAction>
        {verbs.length > 0 && <VerbMenu verbs={verbs} label="More key actions" />}
        {canWrite && (
          // The page's one command while nothing is open. Beside an open key
          // the command is that key's own — Save — and this one steps back.
          <Button
            size="xs"
            variant={selected === undefined ? "default" : "outline"}
            className="h-7 pointer-coarse:rounded-full"
            onClick={onNew}
          >
            <Plus />
            New key
          </Button>
        )}
      </RailHead>

      <div className="flex shrink-0 flex-col gap-2 border-b border-hairline p-2 max-sm:px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <PatternBox pattern={pattern} onApply={(next) => select({ pattern: next })} />
          {tree && (
            <Segments
              label="Arrangement"
              size="inline"
              className="shrink-0"
              value={view}
              onChange={setView}
              options={[
                { value: "tree", label: "Tree" },
                { value: "list", label: "List" },
              ]}
            />
          )}
        </div>
        <ChipStrip aria-label="Key type" role="group" bleed={false}>
          {(redis.engine.can("keyTypeFilter") ? kinds : []).map((kind) => {
            const info = REDIS_KINDS[kind]
            const on = type === info.wire
            const count = counts?.[info.wire]
            return (
              <FilterChip
                key={kind}
                selected={on}
                onClick={() => select({ type: on ? null : info.wire })}
                className="gap-1 px-2"
              >
                <KindMark type={info.wire} className="size-3" />
                {info.label}
                {count !== undefined && <ChipCount>{grouped(count)}</ChipCount>}
              </FilterChip>
            )
          })}
        </ChipStrip>
      </div>

      {view === "tree" ? (
        <TreeBody
          context={context}
          root={root}
          narrowed={narrowed}
          onNew={canWrite ? onNew : undefined}
        />
      ) : (
        <ListBody
          context={context}
          list={list}
          narrowed={narrowed}
          onNew={canWrite ? onNew : undefined}
        />
      )}

      <RailFoot view={view} root={root} list={list} narrowed={narrowed} />
    </Pane>
  )
}

/**
 * The pattern, typed. It is applied on Enter and when the reader pauses: each
 * pattern is a scan of the keyspace, and one per keystroke would be a scan
 * per letter of a name. The address can change it from under the box — a
 * namespace narrowed to, Back — and the box then says what the address says;
 * what is being typed is not replaced by its own echo (`useDeferredSearch`).
 */
function PatternBox({ pattern, onApply }: { pattern: string; onApply: (next: string) => void }) {
  return (
    <SearchInput
      dense
      aria-label="Key pattern"
      placeholder="Pattern — user:*"
      value={pattern}
      onApply={onApply}
      debounceMs={450}
      clearLabel="Clear the pattern"
      spellCheck={false}
      autoComplete="off"
      className="font-id sm:h-7"
      containerClassName="flex-1 sm:w-auto"
    />
  )
}

/** Nothing matched, or nothing is there: which of the two, and what to do about it. */
function NoKeys({
  context,
  narrowed,
  onNew,
}: {
  context: RailContext
  narrowed: boolean
  onNew?: () => void
}) {
  const { pattern, type, redis, saidBeside } = context
  const named = pattern && !hasGlob(pattern)
  if (!narrowed && saidBeside) {
    // The pane beside says what the database is made of, and that it is
    // empty; the way to fill it is the head's New key.
    return <EmptyNote dense>db{redis.db ?? ""} holds no keys yet.</EmptyNote>
  }
  if (!narrowed) {
    return (
      <EmptyState
        icon={Key}
        title={`db${redis.db ?? ""} holds no keys`}
        description="Create the first one here, or pick another database above."
        action={
          onNew && (
            <Button size="sm" variant="outline" onClick={onNew}>
              <Plus />
              New key
            </Button>
          )
        }
      />
    )
  }
  // A narrowing that matched nothing is the rails' one sentence and its way
  // out, not a second empty screen: the box above still holds the pattern.
  if (named) {
    return (
      <EmptyNote
        dense
        action={{
          label: "Search names containing it",
          onClick: () => redis.select({ pattern: `*${globEscape(pattern)}*` }),
        }}
      >
        No key has that name. A pattern with no * or ? is one key&rsquo;s exact name.
      </EmptyNote>
    )
  }
  return (
    <RailNoMatch
      clearLabel="Clear the filter"
      onClear={() => redis.select({ pattern: null, type: null })}
    >
      Nothing in db{redis.db ?? ""} matches {pattern || "*"}
      {type ? ` as ${kindOf(type).label.toLowerCase()}` : ""}.
    </RailNoMatch>
  )
}

function TreeBody({
  context,
  root,
  narrowed,
  onNew,
}: {
  context: RailContext
  root: Paged<TreeLevel>
  narrowed: boolean
  onNew?: () => void
}) {
  const { attach, onKeyDown, onFocus } = useRovingRows<HTMLDivElement>()
  const level = root.state
  return (
    <div
      ref={attach}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      role="group"
      aria-label="Keys by namespace"
      className="min-h-0 flex-1 overflow-auto px-1.5 py-1"
    >
      {root.error && !level ? (
        <ErrorState retryable error={root.error} onRetry={root.reload} className="m-2" />
      ) : !level ? (
        <RailSkeleton groups={0} />
      ) : level.folders.length === 0 && level.keys.length === 0 && root.done ? (
        <NoKeys context={context} narrowed={narrowed} onNew={onNew} />
      ) : (
        <LevelRows context={context} level={level} prefix="" depth={0} />
      )}
    </div>
  )
}

/** The namespaces and the keys directly under one prefix. */
function LevelRows({
  context,
  level,
  prefix,
  depth,
  more,
}: {
  context: RailContext
  level: TreeLevel
  prefix: RedisBytes
  depth: number
  /** For a level below the top: its own walk stopped short, and this continues it. */
  more?: { run: () => void; busy: boolean }
}) {
  const [paged, setShown] = useState(FOLDER_PAGE)
  // The namespace the open key sits under is drawn however far down the
  // level it is: the tree is following that key.
  const selected = typeof context.selected === "string" ? context.selected : undefined
  const onPath =
    selected === undefined
      ? -1
      : level.folders.findIndex(
          (folder) => typeof folder.prefix === "string" && selected.startsWith(folder.prefix),
        )
  const shown = Math.max(paged, onPath + 1)
  const hidden = level.keyCount - level.keys.length
  // Under a pattern, a level that is one namespace and nothing else has one
  // thing to show, and showing it folded is showing nothing.
  const sole = Boolean(context.pattern) && level.folders.length === 1 && level.keys.length === 0
  return (
    <>
      {level.folders.slice(0, shown).map((folder) => (
        <FolderRow
          key={bytesId(folder.prefix)}
          context={context}
          folder={folder}
          depth={depth}
          sole={sole}
        />
      ))}
      {level.folders.length > shown && (
        <NoteRow depth={depth} onClick={() => setShown(shown + FOLDER_PAGE)}>
          Show {grouped(Math.min(FOLDER_PAGE, level.folders.length - shown))} more namespaces of{" "}
          {grouped(level.folders.length)}
        </NoteRow>
      )}
      {level.foldersOmitted > 0 && (
        <NoteRow depth={depth}>
          {grouped(level.foldersOmitted)} more namespaces — narrow the pattern to see them
        </NoteRow>
      )}
      {level.keys.map((entry) => (
        <KeyRow
          key={bytesId(entry.key)}
          entry={entry}
          name={leafName(entry.key, prefix)}
          depth={depth}
          tree
          current={sameBytes(entry.key, context.selected)}
          onOpen={context.onOpen}
        />
      ))}
      {hidden > 0 && typeof prefix === "string" && (
        <NoteRow depth={depth} onClick={() => context.onNarrow(`${globEscape(prefix)}*`)}>
          {grouped(hidden)} more keys here — list them all
        </NoteRow>
      )}
      {more && (
        <NoteRow depth={depth} onClick={more.busy ? undefined : more.run}>
          {more.busy ? "Scanning…" : "Not every key was walked — scan more"}
        </NoteRow>
      )}
    </>
  )
}

const indent = (depth: number) => ({ paddingLeft: `${depth * 14 + 6}px` })

const ROW = cn(
  RAIL_ROW,
  "flex w-full min-w-0 items-center gap-1.5 rounded-lg pr-1.5 text-left text-xs focus-ring-inset transition-colors hover:bg-row-hover",
)

function FolderRow({
  context,
  folder,
  depth,
  sole,
}: {
  context: RailContext
  folder: RedisTreeFolder
  depth: number
  /** The only thing at its level, under a pattern: it opens by itself. */
  sole: boolean
}) {
  const { redis, pattern, type, epoch, open, toggle, unfold, onNarrow } = context
  const id = bytesId(folder.prefix)
  const isOpen = open.has(id)
  // Once per pattern: the reader may fold it again and it stays folded.
  const unfoldSole = useRef(unfold)
  useEffect(() => {
    unfoldSole.current = unfold
  })
  useEffect(() => {
    if (sole) unfoldSole.current(folder.prefix)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- id is the prefix by its bytes: the object naming it is new with every read
  }, [sole, pattern, id])
  const level = usePaged(
    {
      fetch: (cursor, signal) =>
        redisTree(redis.target, { prefix: folder.prefix, pattern, type, cursor }, signal),
      merge: mergeLevel,
      next: (page) => (page.complete ? null : page.cursor),
    },
    `tree:${JSON.stringify([redis.id, redis.scope, pattern, type, id])}`,
    { epoch, enabled: isOpen },
  )
  const name = bytesLabel(folder.name)
  const Chevron = isOpen ? ChevronDown : ChevronRight
  const listable = typeof folder.pattern === "string" ? folder.pattern : undefined
  return (
    <>
      <div className="group flex min-w-0 items-center">
        <button
          type="button"
          data-roving
          tabIndex={-1}
          aria-expanded={isOpen}
          aria-keyshortcuts={listable ? "Shift+Enter" : undefined}
          title={
            listable
              ? `${bytesLabel(folder.prefix)} — Shift+Enter lists its keys`
              : bytesLabel(folder.prefix)
          }
          onClick={() => toggle(folder.prefix)}
          // The row's second verb, from the keyboard: its button beside the
          // row is out of the tab order, so the tree stays one stop.
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !event.shiftKey || !listable) return
            event.preventDefault()
            onNarrow(listable)
          }}
          style={indent(depth)}
          className={cn(ROW, "flex-1")}
        >
          <Chevron aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          {depth === 0 && (
            // A namespace's own hue, at the top level only: the same name is
            // the same colour in the memory analysis and beside this tree.
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: hueFor(name.toLowerCase(), LANES) }}
            />
          )}
          <span className="min-w-0 truncate font-id">{name || "(empty)"}</span>
          <span className="numeric ml-auto shrink-0 pl-2 text-hint text-muted-foreground">
            {grouped(folder.count)}
          </span>
        </button>
        {listable ? (
          <IconAction
            reveal
            // A pointer's shortcut: from the keyboard the row itself does it.
            tabIndex={-1}
            label={`List the keys of ${name}`}
            className="size-6 pointer-coarse:size-11"
            onClick={() => onNarrow(listable)}
          >
            <Filter />
          </IconAction>
        ) : (
          // The control's column, kept: every count of the tree ends on one edge.
          <span className="size-6 shrink-0 pointer-coarse:size-11" />
        )}
      </div>
      {isOpen &&
        (level.error && !level.state ? (
          <NoteRow depth={depth + 1} tone="danger" onClick={level.reload}>
            {level.error.message} — try again
          </NoteRow>
        ) : !level.state ? (
          <div style={indent(depth + 1)} className={cn("flex items-center gap-2 pr-2", RAIL_ROW)}>
            <Skeleton className="h-3 w-32" />
          </div>
        ) : (
          <LevelRows
            context={context}
            level={level.state}
            prefix={folder.prefix}
            depth={depth + 1}
            more={level.done ? undefined : { run: level.more, busy: level.loadingMore }}
          />
        ))}
    </>
  )
}

/** One key: its type's mark, its name, and how large it is. */
function KeyRow({
  entry,
  name,
  depth,
  tree,
  current,
  onOpen,
}: {
  entry: RedisKey
  name: string
  depth: number
  /** A row of the tree: its size ends where a namespace's count does, short of the row's control. */
  tree?: boolean
  current: boolean
  onOpen: (key: RedisBytes) => void
}) {
  const typeId = useId()
  const label = bytesLabel(entry.key)
  const kind = kindOf(entry.type)
  const size = entry.type === "string" ? bytes(entry.size, 0) : grouped(entry.size)
  // What the row shows after the key, and says after it too.
  const left = entry.ttl >= 0 ? ttlShort(entry.ttl) : ""
  const held = kind.member ? size : ""
  const words = [label || "(empty name)", left, held].filter(Boolean).join(" ")
  // The open key's row is brought into sight when it arrives and when it
  // becomes the open one: the tree opened itself to show where the key is.
  const row = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" })
  }, [current])
  return (
    <button
      ref={row}
      type="button"
      data-roving
      tabIndex={-1}
      aria-current={current ? "true" : undefined}
      aria-label={`Open ${words}`}
      aria-describedby={typeId}
      title={entry.ttl >= 0 ? `${label} — expires in ${ttlWord(entry.ttl)}` : label}
      onClick={() => onOpen(entry.key)}
      style={indent(depth)}
      className={cn(ROW, tree && "pr-7.5 pointer-coarse:pr-12.5", current && rowChosen)}
    >
      {/* The chevron's width, so a key's mark sits under its namespace's name. */}
      {depth > 0 && <span className="w-3 shrink-0" />}
      <KindMark type={entry.type} />
      {/* Not drawn at all rather than for a screen reader alone, or it would count as a word the
          row shows and its name leaves out. */}
      <span id={typeId} hidden>
        {kind.label}
      </span>
      <span className="min-w-0 truncate font-id">{name || "(empty name)"}</span>{" "}
      <span className="numeric ml-auto flex shrink-0 items-baseline gap-1.5 pl-2 text-hint text-muted-foreground">
        {/* How long it has left, in words: a glyph this small read as a dot. */}
        {left && <span className="text-faint">{left}</span>} {held && <span>{held}</span>}
      </span>
    </button>
  )
}

/** A line of the tree that is about the tree: how much more there is, and the press that fetches it. */
function NoteRow({
  depth,
  tone,
  onClick,
  children,
}: {
  depth: number
  tone?: "danger"
  onClick?: () => void
  children: React.ReactNode
}) {
  const text = cn(
    "min-w-0 truncate text-hint",
    tone === "danger" ? "text-destructive" : "text-muted-foreground",
  )
  if (!onClick) {
    return (
      <div style={indent(depth)} className={cn("flex items-center pr-2", RAIL_ROW)}>
        <span className={cn(text, "pl-4.5")}>{children}</span>
      </div>
    )
  }
  return (
    <button
      type="button"
      data-roving
      tabIndex={-1}
      onClick={onClick}
      style={indent(depth)}
      className={cn(ROW, "hover:text-foreground")}
    >
      <span className={cn(text, "pl-4.5")}>{children}</span>
    </button>
  )
}

function ListBody({
  context,
  list,
  narrowed,
  onNew,
}: {
  context: RailContext
  list: Paged<KeyList>
  narrowed: boolean
  onNew?: () => void
}) {
  const { attach, onKeyDown, onFocus } = useRovingRows<HTMLDivElement>()
  // Count the same pitch as RAIL_ROW or a long list skips keys as it scrolls.
  const phone = useBelow("sm")
  const touch = useMediaQuery("(pointer: coarse)")
  const keys = list.state?.keys ?? []
  const {
    attach: scroller,
    onScroll,
    slice,
    height,
    offset,
  } = useRowWindow(
    keys.length,
    touch ? RAIL_ROW_PX.touch : phone ? RAIL_ROW_PX.phone : RAIL_ROW_PX.base,
  )
  return (
    <div
      ref={attach}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      role="group"
      aria-label="Keys"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-auto px-1.5">
        {list.error && !list.state ? (
          <ErrorState retryable error={list.error} onRetry={list.reload} className="m-2" />
        ) : !list.state ? (
          <RailSkeleton groups={0} />
        ) : keys.length === 0 && list.done ? (
          <NoKeys context={context} narrowed={narrowed} onNew={onNew} />
        ) : (
          <div style={{ height }} className="relative">
            <div style={{ transform: `translateY(${offset}px)` }}>
              {keys.slice(slice.start, slice.end).map((entry) => (
                <KeyRow
                  key={bytesId(entry.key)}
                  entry={entry}
                  name={bytesLabel(entry.key)}
                  depth={0}
                  current={sameBytes(entry.key, context.selected)}
                  onOpen={context.onOpen}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** How far the scan has come, and the press that takes it further. */
function RailFoot({
  view,
  root,
  list,
  narrowed,
}: {
  view: RailView
  root: Paged<TreeLevel>
  list: Paged<KeyList>
  narrowed: boolean
}) {
  const scan = view === "tree" ? root : list
  if (!scan.state) return null
  const words =
    view === "tree" && root.state
      ? scanProgress({
          found: root.state.count,
          scanned: root.state.scanned,
          total: root.state.total,
          complete: root.done,
          filtered: narrowed,
        })
      : list.state
        ? scanProgress({
            found: list.state.keys.length,
            total: list.state.total,
            complete: list.done,
            filtered: narrowed,
          })
        : ""
  return (
    <PaneFooter className="gap-2 text-hint text-muted-foreground max-sm:px-3">
      <span data-slot="redis-scan-progress" className="numeric min-w-0 flex-1 truncate">
        {scan.error ? `${words} — the last read failed` : words}
      </span>
      {scan.reloading && <Spinner className="size-3" />}
      {!scan.done && (
        <Button size="xs" variant="outline" pending={scan.loadingMore} onClick={scan.more}>
          Scan more
        </Button>
      )}
    </PaneFooter>
  )
}
