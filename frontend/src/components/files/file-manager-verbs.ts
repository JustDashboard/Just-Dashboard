import type { FileEntry } from "@/lib/types"
import { plural } from "@/lib/format"
import type { FolderColour } from "@/components/file-icon"
import { colourVerb, type Verb } from "@/components/files/file-actions"
import type { TileSize } from "@/components/files/grid-view"
import type { FileSearchMode } from "@/components/files/quick-open"
import {
  SORT_KEYS,
  TILE_NAMES,
  type Sort,
  type ViewMode,
} from "@/components/files/file-manager-parts"

export type VerbsContext = {
  /** Held inside one place: the Files page's own verbs (star, colour all) are left out. */
  scoped: boolean
  canWrite: boolean
  here: FileEntry | null
  entries: FileEntry[]
  clipCount: number | null
  starred: boolean
  canForward: boolean
  up: string | null
  view: ViewMode
  tile: TileSize
  showHidden: boolean
  sort: Sort
  defaultColour: FolderColour | undefined
  folderColour: FolderColour | undefined
  forward: () => void
  navigate: (path: string) => void
  reload: () => void
  search: (mode: FileSearchMode) => void
  setSelected: (paths: Set<string>) => void
  toggleStar: (dir: string, name: string) => void
  setColour: (target: FileEntry, colour: FolderColour) => void
  setDefaultColour: (colour: FolderColour) => void
  setView: (v: ViewMode) => void
  setTile: (v: TileSize) => void
  setShowHidden: (v: boolean) => void
  setSort: (s: Sort) => void
  newFolder: () => void
  newFile: () => void
  fetchLink: () => void
  uploadFiles: () => void
  uploadFolder: () => void
  paste: () => void
  /** Where the embed's "Open in Files" goes. */
  filesHref: string | null
}

/**
 * The folder's verbs, worded once for both menus: a right-click on the space
 * between rows, and a phone's More. The right-click menu names the key beside
 * each; a phone's menu does not, having no Ctrl to name.
 *
 * Named as a hook, though it holds no state, so the handlers it is given may
 * close over the manager's refs (the upload inputs) without being read in render.
 */
export function useFileManagerVerbs(ctx: VerbsContext): { background: Verb[][]; more: Verb[][] } {
  const { canWrite, here } = ctx
  const pasteLabel =
    canWrite && ctx.clipCount !== null ? `Paste ${plural(ctx.clipCount, "item")}` : null
  const selectAllVerb: Verb = {
    id: "select-all",
    label: "Select all",
    onSelect: () => ctx.setSelected(new Set(ctx.entries.map((e) => e.path))),
  }
  const refreshVerb: Verb = { id: "refresh", label: "Refresh", onSelect: ctx.reload }
  const starVerbs: Verb[] =
    canWrite && here && !ctx.scoped
      ? [
          {
            id: "star",
            label: ctx.starred ? "Unstar this folder" : "Star this folder",
            onSelect: () => ctx.toggleStar(here.path, here.name),
          },
        ]
      : []
  const filesVerbs: Verb[] = ctx.filesHref
    ? [{ id: "open-in-files", label: "Open in Files", href: ctx.filesHref, internal: true }]
    : []

  const background: Verb[][] = [
    canWrite
      ? [
          { id: "new-folder", label: "New folder", onSelect: ctx.newFolder },
          { id: "new-file", label: "New file", onSelect: ctx.newFile },
          { id: "fetch-link", label: "From a link…", onSelect: ctx.fetchLink },
          { id: "upload", label: "Upload files…", onSelect: ctx.uploadFiles },
        ]
      : [],
    pasteLabel ? [{ id: "paste", label: pasteLabel, onSelect: ctx.paste, shortcut: "⌃V" }] : [],
    [{ ...selectAllVerb, shortcut: "⌃A" }, refreshVerb],
    canWrite && here
      ? [
          ...starVerbs,
          colourVerb(ctx.folderColour ?? "blue", (colour) => ctx.setColour(here, colour)),
        ]
      : [],
    filesVerbs,
  ]

  /*
   * What a phone's strip has no room to draw: everything the wide strip
   * holds beyond back, the path, find and New. The folder's own colour is not
   * among them because the Details pane opens on its swatches.
   */
  const more: Verb[][] = [
    [
      ...(ctx.canForward ? [{ id: "forward", label: "Forward", onSelect: ctx.forward }] : []),
      ...(ctx.up
        ? [{ id: "parent", label: "Parent folder", onSelect: () => ctx.navigate(ctx.up!) }]
        : []),
      refreshVerb,
    ],
    [{ id: "search-inside", label: "Search inside files", onSelect: () => ctx.search("content") }],
    canWrite
      ? [
          {
            id: "upload",
            label: "Upload",
            submenu: [
              { id: "upload-files", label: "Files…", onSelect: ctx.uploadFiles },
              { id: "upload-folder", label: "Folder…", onSelect: ctx.uploadFolder },
            ],
          },
          ...(pasteLabel ? [{ id: "paste", label: pasteLabel, onSelect: ctx.paste }] : []),
        ]
      : [],
    [
      {
        id: "view",
        label: "View",
        submenu: [
          {
            id: "view-list",
            label: "List",
            checked: ctx.view === "list",
            onSelect: () => ctx.setView("list"),
          },
          {
            id: "view-grid",
            label: "Tiles",
            checked: ctx.view === "grid",
            onSelect: () => ctx.setView("grid"),
          },
          ...(ctx.view === "grid"
            ? (["sm", "md", "lg"] as const).map((size) => ({
                id: `tile-${size}`,
                label: `${TILE_NAMES[size]} tiles`,
                checked: ctx.tile === size,
                onSelect: () => ctx.setTile(size),
              }))
            : []),
          {
            id: "hidden",
            label: "Hidden files",
            checked: ctx.showHidden,
            onSelect: () => ctx.setShowHidden(!ctx.showHidden),
          },
        ],
      },
      {
        id: "sort",
        label: "Sort by",
        submenu: SORT_KEYS.map((key) => ({
          id: `sort-${key.id}`,
          label:
            ctx.sort.key === key.id
              ? `${key.label} ${ctx.sort.dir === "asc" ? "↑" : "↓"}`
              : key.label,
          checked: ctx.sort.key === key.id,
          onSelect: () =>
            ctx.setSort({
              key: key.id,
              dir: ctx.sort.key === key.id && ctx.sort.dir === "asc" ? "desc" : "asc",
            }),
        })),
      },
    ],
    [
      selectAllVerb,
      ...starVerbs,
      ...(canWrite && !ctx.scoped
        ? [
            {
              ...colourVerb(ctx.defaultColour ?? "blue", (colour) => ctx.setDefaultColour(colour)),
              id: "colour-all",
              label: "Colour all folders",
            },
          ]
        : []),
    ],
    filesVerbs,
  ]
  return { background, more }
}
