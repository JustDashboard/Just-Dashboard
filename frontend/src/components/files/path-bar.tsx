"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ChevronRight, CornerDownLeft, FolderClosed, Home, Pencil } from "@/components/icons"
import { get } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { FileEntry } from "@/lib/types"
import { InputGroupInput } from "@/components/ui/input-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { IconAction } from "@/components/icon-action"
import { useEdgeFade } from "@/components/tabs"
import { useDropTarget, type DropMode } from "@/components/files/dnd"
import { filesOwnKeyboard, isTypingTarget } from "@/components/files/keyboard"
import { scopedCrumbs, type ScopeRoot } from "@/components/files/scope"

const clean = (p: string) => p.replace(/\/+$/, "") || "/"

/**
 * Where you are, and the way to say where you want to be.
 *
 * The breadcrumb answers the first; the second used to be a dialog called
 * "Go to…", which is a modal in front of a text field in front of a page whose
 * whole subject is that path. Clicking the bar — or Ctrl+L, which is the same
 * chord as the browser's own address bar — turns it into that text field in
 * place, with completion on Tab, so typing `/var/www` is as fast here as it is
 * in a shell.
 *
 * The separators are not decoration either: each one lists the folders beside
 * the crumb after it, which is how you get from `/var/www/site-a/public` to
 * `site-b` without walking back up three levels.
 *
 * Every crumb is also a drop target, so a row dragged up onto `www` lands in
 * /var/www — the one move a tree beside the listing does not make easy.
 *
 * Held inside one place (`root`, the embedded manager's), the crumbs start at
 * that place under its own name and there is no field to type a path into: a
 * typed path is the server's, and the place is somewhere inside it.
 */
export function PathBar({
  path,
  compact,
  home,
  root,
  onNavigate,
  onDropPaths,
  onDropFiles,
  className,
}: {
  path: string
  compact: boolean
  home?: string
  root?: ScopeRoot
  onNavigate: (path: string) => void
  onDropPaths?: (paths: string[], dir: string, mode: DropMode) => void
  onDropFiles?: (transfer: DataTransfer, dir: string) => void
  className?: string
}) {
  const [editing, setEditing] = useState(false)

  const typed = !root
  useEffect(() => {
    if (!typed) return
    const onKey = (event: KeyboardEvent) => {
      if (!filesOwnKeyboard(event) || isTypingTarget(event.target)) return
      if (event.key.toLowerCase() !== "l" || !(event.metaKey || event.ctrlKey) || event.shiftKey) {
        return
      }
      // A dialog open anywhere owns the keyboard; the editor's own Ctrl+L
      // must not flip a path bar the operator cannot see into a text field.
      event.preventDefault()
      setEditing(true)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [typed])

  const crumbs = useMemo(() => {
    if (root) return scopedCrumbs(path, root)
    const parts = clean(path).split("/").filter(Boolean)
    const out: { label: string; href: string }[] = []
    let acc = ""
    for (const part of parts) {
      acc += `/${part}`
      out.push({ label: part, href: acc })
    }
    return out
  }, [path, root])

  // Where you are is the last crumb, so a path longer than its field shows
  // its end: it used to open on `/` and leave the open folder off the edge,
  // which on a phone is every path three folders deep.
  const { ref: trail, className: shade, onScroll, onFocus } = useEdgeFade<HTMLDivElement>()
  useLayoutEffect(() => {
    const el = trail.current
    if (!el) return
    const showEnd = () => {
      el.scrollTo({ left: el.scrollWidth })
    }
    showEnd()
    // Turning a tablet or opening the sidebar can narrow the same path.
    const observer = new ResizeObserver(showEnd)
    observer.observe(el)
    return () => observer.disconnect()
  }, [path, editing, trail])

  if (editing) {
    return (
      <PathInput
        initial={path}
        onCancel={(restoreFocus) => {
          setEditing(false)
          if (!restoreFocus) return
          requestAnimationFrame(() => {
            document
              .querySelector<HTMLElement>("[data-file-listing]")
              ?.focus({ preventScroll: true })
          })
        }}
        onSubmit={(next) => {
          setEditing(false)
          onNavigate(clean(next))
        }}
        className={className}
      />
    )
  }

  const homeButton = !root && (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="hit-area flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground focus-ring-inset transition-colors hover:bg-fill hover:text-foreground pointer-coarse:size-11"
          onClick={() => onNavigate(home ?? "/")}
        >
          <Home className="size-3.5" />
          <span className="sr-only">Home</span>
        </button>
      </TooltipTrigger>
      <TooltipContent>{home ? `Home — ${home}` : "Root"}</TooltipContent>
    </Tooltip>
  )

  return (
    <div className={cn("group/path flex min-w-0 items-center gap-0.5", className)}>
      {!compact && homeButton}
      <div
        ref={trail}
        onScroll={onScroll}
        onFocus={onFocus}
        className={cn(
          // The scroller stops on whole pixels, so the last chevron needs one to spare.
          "flex min-w-0 flex-1 [scrollbar-width:none] items-center overflow-x-auto pr-0.5",
          shade,
        )}
      >
        {/* A pinned Home would leave only the last chevron visible at 360px. */}
        {compact && homeButton}
        {!root && <SiblingMenu dir="/" onNavigate={onNavigate} />}
        {crumbs.map((crumb, i) => (
          <div key={crumb.href} className="flex shrink-0 items-center">
            <Crumb
              href={crumb.href}
              label={crumb.label}
              last={i === crumbs.length - 1}
              onNavigate={onNavigate}
              onDropPaths={onDropPaths}
              onDropFiles={onDropFiles}
            />
            <SiblingMenu dir={crumb.href} onNavigate={onNavigate} />
          </div>
        ))}
      </div>

      {typed && (
        <IconAction
          label="Type a path"
          tooltip="Type a path (Ctrl+L)"
          className="shrink-0 text-muted-foreground focus-ring-inset pointer-fine:size-7 [&_svg:not([class*='size-'])]:size-3"
          reveal
          revealGroup="path"
          onClick={() => setEditing(true)}
        >
          <Pencil />
        </IconAction>
      )}
    </div>
  )
}

function Crumb({
  href,
  label,
  last,
  onNavigate,
  onDropPaths,
  onDropFiles,
}: {
  href: string
  label: string
  last: boolean
  onNavigate: (path: string) => void
  onDropPaths?: (paths: string[], dir: string, mode: DropMode) => void
  onDropFiles?: (transfer: DataTransfer, dir: string) => void
}) {
  // The folder being browsed is not a target for its own rows.
  const drop = useDropTarget({ dir: last ? null : href, onDropPaths, onDropFiles })
  return (
    <button
      type="button"
      {...drop.handlers}
      className={cn(
        "min-w-6 rounded-md px-1.5 py-0.5 text-body text-muted-foreground focus-ring-inset transition-colors hover:bg-fill hover:text-foreground pointer-coarse:h-11 pointer-coarse:min-w-11 pointer-coarse:px-1",
        last && "font-medium text-foreground",
        drop.over && "bg-wash-brand",
      )}
      onClick={() => onNavigate(href)}
    >
      {label}
    </button>
  )
}

/** The folders inside one crumb, so a sideways move is one click. */
function SiblingMenu({ dir, onNavigate }: { dir: string; onNavigate: (path: string) => void }) {
  const [entries, setEntries] = useState<FileEntry[]>()
  const [loading, setLoading] = useState(false)

  const load = async () => {
    if (entries || loading) return
    setLoading(true)
    try {
      const listing = await get<{ entries: FileEntry[] }>("/files/list", { path: dir })
      setEntries(listing.entries.filter((e) => e.isDir).slice(0, 100))
    } catch {
      setEntries([])
    } finally {
      setLoading(false)
    }
  }

  return (
    <DropdownMenu onOpenChange={(open) => open && load()}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          // The face is round, and a round box gives its corners away: the press box is square.
          className="hit-area flex size-6 shrink-0 items-center justify-center rounded-full text-faint focus-ring-inset transition-colors hover:bg-fill hover:text-foreground pointer-coarse:size-11"
          aria-label={`Folders in ${dir}`}
        >
          <ChevronRight className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        phoneTitle={`Folders in ${dir}`}
        align="start"
        className="w-56 [--menu-limit:--spacing(80)]"
      >
        {loading && <DropdownMenuItem disabled>Reading…</DropdownMenuItem>}
        {entries?.length === 0 && <DropdownMenuItem disabled>No folders here</DropdownMenuItem>}
        {entries?.map((entry) => (
          <DropdownMenuItem key={entry.path} onSelect={() => onNavigate(entry.path)}>
            <span className="truncate">{entry.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The path as a text field, with completion.
 *
 * Tab completes to the longest common prefix of what matches — the behaviour a
 * shell has, and the one people's hands already know. Arrow keys walk the
 * suggestions, Enter goes, Escape puts the breadcrumb back.
 */
function PathInput({
  initial,
  onSubmit,
  onCancel,
  className,
}: {
  initial: string
  onSubmit: (path: string) => void
  onCancel: (restoreFocus?: boolean) => void
  className?: string
}) {
  const [value, setValue] = useState(initial)
  const [matches, setMatches] = useState<FileEntry[]>([])
  const [highlight, setHighlight] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    // Debounced, because this fires per keystroke and each one is a readdir on
    // the server.
    const timer = setTimeout(() => {
      get<FileEntry[]>("/files/complete", { prefix: value, limit: 40 }, controller.signal)
        .then((entries) => {
          setMatches(entries)
          setHighlight(-1)
        })
        .catch(() => undefined)
    }, 90)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [value])

  const accept = (entry: FileEntry) => {
    setValue(entry.isDir ? `${entry.path}/` : entry.path)
    // Enter can follow the tap before the next directory has been read.
    setHighlight(-1)
    inputRef.current?.focus()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "Escape":
        event.preventDefault()
        event.stopPropagation()
        onCancel(true)
        break
      case "Enter":
        event.preventDefault()
        if (highlight >= 0 && matches[highlight]) {
          const chosen = matches[highlight]
          if (chosen.isDir) accept(chosen)
          else onSubmit(chosen.path)
        } else {
          onSubmit(value)
        }
        break
      case "ArrowDown":
        event.preventDefault()
        setHighlight((h) => Math.min(matches.length - 1, h + 1))
        break
      case "ArrowUp":
        event.preventDefault()
        setHighlight((h) => Math.max(-1, h - 1))
        break
      case "Tab": {
        event.preventDefault()
        if (matches.length === 0) return
        if (matches.length === 1) {
          accept(matches[0])
          return
        }
        // The longest common prefix, exactly as a shell does it: completing to
        // the first match instead would take you somewhere you did not ask for
        // the moment two folders share a beginning.
        const common = longestCommonPrefix(matches.map((m) => m.name))
        const base = value.endsWith("/") ? value : value.slice(0, value.lastIndexOf("/") + 1)
        if (common) setValue(base + common)
        break
      }
    }
  }

  return (
    <div className={cn("relative min-w-0 flex-1", className)}>
      <InputGroupInput
        aria-label="Folder path"
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={(e) => {
          // A click on a suggestion must not be read as leaving the field.
          if (!e.relatedTarget?.closest("[data-path-suggestions]")) onCancel()
        }}
        spellCheck={false}
        autoComplete="off"
        placeholder="/var/www"
        className="h-7 pr-24 pl-1.5 font-id text-xs sm:h-7 pointer-coarse:h-11 pointer-coarse:pr-1.5 pointer-coarse:text-base"
      />
      <span className="pointer-events-none absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-1 text-micro text-muted-foreground pointer-coarse:hidden">
        Tab completes
        <CornerDownLeft className="size-3" />
      </span>
      {matches.length > 0 && (
        <div
          data-path-suggestions
          className="absolute top-full right-0 left-0 z-overlay mt-1.5 max-h-72 overflow-y-auto glass-menu p-1.5 concentric-1.5 pointer-coarse:max-h-[min(--spacing(72),40svh)]"
        >
          {matches.map((entry, i) => (
            <button
              key={entry.path}
              type="button"
              className={cn(
                "flex w-full items-center gap-2 rounded-concentric px-2 py-1 text-left font-id text-xs pointer-coarse:min-h-11",
                i === highlight ? "glass-hover" : "hover:glass-hover",
              )}
              onMouseEnter={() => setHighlight(i)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => (entry.isDir ? accept(entry) : onSubmit(entry.path))}
            >
              <FolderClosed
                className={cn(
                  "size-3.5 shrink-0",
                  entry.isDir ? "fill-primary/20 text-primary" : "opacity-0",
                )}
              />
              <span className="truncate">{entry.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function longestCommonPrefix(names: string[]): string {
  if (names.length === 0) return ""
  let prefix = names[0]
  for (const name of names.slice(1)) {
    let i = 0
    while (i < prefix.length && i < name.length && prefix[i] === name[i]) i++
    prefix = prefix.slice(0, i)
    if (!prefix) break
  }
  return prefix
}
