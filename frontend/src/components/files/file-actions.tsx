"use client"

import { useRef, useState } from "react"
import { VerbItems, type MenuVerb } from "@/components/verbs"
import { downloadUrl } from "@/lib/api"
import type { FileEntry } from "@/lib/types"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu"
import { copyText } from "@/lib/clipboard"
import { isArchive, mediaKind } from "@/components/files/media"
import { FolderSwatch } from "@/components/file-icon"
import { FOLDER_COLOURS, FOLDER_COLOUR_NAMES, type FolderColour } from "@/components/folder-colours"

export { isArchive, isImage } from "@/components/files/media"

/**
 * What the reader may do from a row's menu. `terminal` is the shell's own
 * capability, apart from the file ones: a reader below it was offered "Open
 * a shell here", which the terminal then refused.
 */
export type RowCaps = { write: boolean; destruct: boolean; admin: boolean; terminal: boolean }

export type FileActions = {
  /** What a double-click does: a folder opens, text edits, media views. */
  onOpen: () => void
  /** The full-screen viewer. Space, in the listing. */
  onView: () => void
  /** The code editor, whatever the file looks like. */
  onEdit: () => void
  onRename: () => void
  onDuplicate: () => void
  onCopy: () => void
  onCut: () => void
  onExtract: () => void
  onPermissions: () => void
  onDelete: () => void
  /** Delete without the Trash: Shift+Delete. */
  onDeleteForGood?: () => void
  onEditImage: () => void
  /** Left out where a star means nothing: a place held inside another page. */
  onToggleStar?: () => void
  starred: boolean
  /** The colour a folder is drawn in, and the way to change it. */
  colour: FolderColour
  onColour: (colour: FolderColour) => void
  /**
   * A link that leads out of the place the manager is held in (`scope.ts`):
   * only what acts on the link itself, and Open, which says why it is not.
   */
  leaves?: boolean
}

/**
 * A folder's colour, as a verb with the nine labels under it. The swatch in
 * front of each is the folder as it would be drawn, so the choice is made by
 * looking rather than by reading nine colour names.
 */
export function colourVerb(
  current: FolderColour,
  onPick: (colour: FolderColour) => void,
): MenuVerb {
  return {
    key: "colour",
    label: "Colour",
    mark: <FolderSwatch colour={current} className="size-3.5" />,
    submenu: FOLDER_COLOURS.map((colour) => ({
      key: `colour-${colour}`,
      label: FOLDER_COLOUR_NAMES[colour],
      mark: <FolderSwatch colour={colour} className="size-3.5" />,
      checked: colour === current,
      run: () => onPick(colour),
    })),
  }
}

export function archiveHref(base: string, paths: string[], format: "zip" | "tar.gz") {
  return (
    downloadUrl("/files/archive", { base, format }) +
    paths.map((p) => `&path=${encodeURIComponent(p)}`).join("")
  )
}

/**
 * Every operation the backend supports, reachable from one entry.
 *
 * An action that only makes sense sometimes appears only then: extract on an
 * archive, the image editor on an image, permissions for an admin, a shell
 * and the repository view on a folder.
 */
export function fileVerbs(entry: FileEntry, caps: RowCaps, actions: FileActions): MenuVerb[][] {
  if (actions.leaves) return leavingVerbs(entry, caps, actions)
  const kind = entry.isDir ? null : mediaKind(entry.name)
  const groups: MenuVerb[][] = []

  const open: MenuVerb[] = []
  if (entry.isDir) {
    open.push({
      key: "open",
      label: "Open",
      run: actions.onOpen,
      shortcut: "↵",
    })
  } else {
    open.push({
      key: "view",
      label: kind ? "View" : "Quick look",
      run: actions.onView,
      shortcut: "Space",
    })
    open.push({ key: "edit", label: "Open in editor", run: actions.onEdit })
    if (kind === "image" && caps.write) {
      open.push({
        key: "image",
        label: "Edit image…",
        run: actions.onEditImage,
      })
    }
  }
  groups.push(open)

  const take: MenuVerb[] = []
  if (entry.isDir) {
    take.push(
      {
        key: "zip",
        label: "Download as .zip",
        href: archiveHref(entry.path, [entry.path], "zip"),
        download: true,
      },
      {
        key: "tgz",
        label: "Download as .tar.gz",
        href: archiveHref(entry.path, [entry.path], "tar.gz"),
        download: true,
      },
    )
  } else {
    take.push({
      key: "download",
      label: "Download",
      href: downloadUrl("/files/download", { path: entry.path }),
      download: true,
    })
  }
  take.push({
    key: "path",
    label: "Copy path",
    run: () => void copyText(entry.path, "Path copied"),
  })
  groups.push(take)

  if (entry.isDir) {
    // The two places an operator goes next from a folder. Both are deep
    // links the other pages already accept; the shell only for a reader the
    // terminal lets in.
    const go: MenuVerb[] = [
      ...(caps.terminal
        ? [
            {
              key: "shell",
              label: "Open a shell here",
              href: `/terminal?cwd=${encodeURIComponent(entry.path)}`,
              internal: true,
            },
          ]
        : []),
      {
        key: "git",
        label: "Open in Git",
        href: `/git?repo=${encodeURIComponent(entry.path)}`,
        internal: true,
      },
    ]
    if (caps.write) {
      if (actions.onToggleStar) {
        go.push({
          key: "star",
          label: actions.starred ? "Unstar folder" : "Star folder",
          run: actions.onToggleStar,
        })
      }
      go.push(colourVerb(actions.colour, actions.onColour))
    }
    groups.push(go)
  }

  if (caps.write) {
    const change = entryChanges(actions)
    if (!entry.isDir && isArchive(entry.name)) {
      change.push({
        key: "extract",
        label: "Extract here",
        run: actions.onExtract,
      })
    }
    groups.push(change)
  }

  if (caps.admin) {
    groups.push([{ key: "permissions", label: "Permissions…", run: actions.onPermissions }])
  }

  if (caps.destruct) groups.push(entryRemovals(actions))
  return groups
}

/** These operations act on the directory entry, even for a link leaving a scoped folder. */
function entryChanges(actions: FileActions): MenuVerb[] {
  return [
    { key: "rename", label: "Rename", run: actions.onRename, shortcut: "F2" },
    { key: "duplicate", label: "Duplicate", run: actions.onDuplicate },
    { key: "copy", label: "Copy", run: actions.onCopy, shortcut: "⌃C" },
    { key: "cut", label: "Cut", run: actions.onCut, shortcut: "⌃X" },
  ]
}

function entryRemovals(actions: FileActions): MenuVerb[] {
  const verbs: MenuVerb[] = [
    { key: "delete", label: "Delete", run: actions.onDelete, danger: true, shortcut: "Del" },
  ]
  if (actions.onDeleteForGood) {
    verbs.push({
      key: "delete-permanently",
      label: "Delete permanently",
      run: actions.onDeleteForGood,
      danger: true,
      shortcut: "⇧Del",
    })
  }
  return verbs
}

/**
 * A link that leads out of the held place: nothing that reads or writes
 * through it — view, edit, download, extract, a shell or Git there — but what
 * moves, names or removes the link itself, which stays inside.
 */
function leavingVerbs(entry: FileEntry, caps: RowCaps, actions: FileActions): MenuVerb[][] {
  const groups: MenuVerb[][] = [
    [{ key: "open", label: "Open", run: actions.onOpen, shortcut: "↵" }],
    [
      {
        key: "path",
        label: "Copy path",
        run: () => void copyText(entry.path, "Path copied"),
      },
    ],
  ]
  if (caps.write) groups.push(entryChanges(actions))
  if (caps.destruct) groups.push(entryRemovals(actions))
  return groups
}

/**
 * The right-click menu over the whole listing.
 *
 * One menu root for the listing rather than one per row: the row under the
 * pointer is read off the element the click landed on (`data-entry-path`),
 * so five hundred rows cost five hundred attributes rather than five hundred
 * menu instances. A right-click on the space between rows gets the folder's
 * own verbs — new folder, upload, paste — which is what that gesture means in
 * every file manager.
 */
export function ListingContextMenu({
  caps,
  resolve,
  actionsFor,
  background,
  onTarget,
  className,
  children,
}: {
  caps: RowCaps
  resolve: (path: string) => FileEntry | undefined
  actionsFor: (entry: FileEntry) => FileActions
  /** The verbs for the folder itself, when nothing in particular was clicked. */
  background: MenuVerb[][]
  /** The entry the menu opened on, so the page can make it the active row. */
  onTarget?: (entry: FileEntry | null) => void
  className?: string
  children: React.ReactNode
}) {
  const [target, setTarget] = useState<FileEntry | null>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const groups = target ? fileVerbs(target, caps, actionsFor(target)) : background
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) setTarget(null)
      }}
    >
      <ContextMenuTrigger asChild>
        <div
          className={className}
          onPointerDownCapture={(event) => {
            if (event.pointerType !== "touch" && event.pointerType !== "pen") return
            // Radix's long-press opens directly from pointerdown, without
            // dispatching the contextmenu event used by a mouse.
            const el = (event.target as HTMLElement).closest<HTMLElement>("[data-entry-path]")
            const entry = el?.dataset.entryPath ? resolve(el.dataset.entryPath) : undefined
            setTarget(entry ?? null)
            onTarget?.(entry ?? null)
          }}
          onKeyDownCapture={(event) => {
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
            const el = (event.target as HTMLElement).closest<HTMLElement>("[data-entry-path]")
            if (!el) return
            event.preventDefault()
            returnFocus.current = event.target as HTMLElement
            const rect = el.getBoundingClientRect()
            el.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: rect.left + Math.min(rect.width / 2, 80),
                clientY: rect.top + rect.height / 2,
              }),
            )
          }}
          onContextMenuCapture={(event) => {
            if (event.nativeEvent.isTrusted) returnFocus.current = null
            const el = (event.target as HTMLElement).closest<HTMLElement>("[data-entry-path]")
            const entry = el?.dataset.entryPath ? resolve(el.dataset.entryPath) : undefined
            setTarget(entry ?? null)
            onTarget?.(entry ?? null)
          }}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-56"
        onCloseAutoFocus={(event) => {
          const target = returnFocus.current
          returnFocus.current = null
          if (!target?.isConnected) return
          event.preventDefault()
          target.focus({ preventScroll: true })
        }}
      >
        <VerbItems groups={groups} kind="context" />
      </ContextMenuContent>
    </ContextMenu>
  )
}
