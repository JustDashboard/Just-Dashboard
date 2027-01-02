import type { FileEntry } from "@/lib/types"
import { plural } from "@/lib/format"
import type { FolderColour } from "@/components/folder-colours"
import { colourVerb } from "@/components/files/file-actions"
import type { MenuVerb } from "@/components/verbs"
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
export function useFileManagerVerbs(ctx: VerbsContext): {
  background: MenuVerb[][]
  more: MenuVerb[][]
} {
  const { canWrite, here } = ctx
  const pasteLabel =
    canWrite && ctx.clipCount !== null ? `Paste ${plural(ctx.clipCount, "item")}` : null
  const selectAllVerb: MenuVerb = {
    key: "select-all",
    label: "Select all",
    run: () => ctx.setSelected(new Set(ctx.entries.map((e) => e.path))),
  }
  const refreshVerb: MenuVerb = { key: "refresh", label: "Refresh", run: ctx.reload }
  const starVerbs: MenuVerb[] =
    canWrite && here && !ctx.scoped
      ? [
          {
            key: "star",
            label: ctx.starred ? "Unstar this folder" : "Star this folder",
            run: () => ctx.toggleStar(here.path, here.name),
          },
        ]
      : []
  const filesVerbs: MenuVerb[] = ctx.filesHref
    ? [{ key: "open-in-files", label: "Open in Files", href: ctx.filesHref, internal: true }]
    : []

  const background: MenuVerb[][] = [
    canWrite
      ? [
          { key: "new-folder", label: "New folder", run: ctx.newFolder },
          { key: "new-file", label: "New file", run: ctx.newFile },
          { key: "fetch-link", label: "From a link…", run: ctx.fetchLink },
          { key: "upload", label: "Upload files…", run: ctx.uploadFiles },
        ]
      : [],
    pasteLabel ? [{ key: "paste", label: pasteLabel, run: ctx.paste, shortcut: "⌃V" }] : [],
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
  const more: MenuVerb[][] = [
    [
      ...(ctx.canForward ? [{ key: "forward", label: "Forward", run: ctx.forward }] : []),
      ...(ctx.up
        ? [{ key: "parent", label: "Parent folder", run: () => ctx.navigate(ctx.up!) }]
        : []),
      refreshVerb,
    ],
    [{ key: "search-inside", label: "Search inside files", run: () => ctx.search("content") }],
    canWrite
      ? [
          {
            key: "upload",
            label: "Upload",
            submenu: [
              { key: "upload-files", label: "Files…", run: ctx.uploadFiles },
              { key: "upload-folder", label: "Folder…", run: ctx.uploadFolder },
            ],
          },
          ...(pasteLabel ? [{ key: "paste", label: pasteLabel, run: ctx.paste }] : []),
        ]
      : [],
    [
      {
        key: "view",
        label: "View",
        submenu: [
          {
            key: "view-list",
            label: "List",
            checked: ctx.view === "list",
            run: () => ctx.setView("list"),
          },
          {
            key: "view-grid",
            label: "Tiles",
            checked: ctx.view === "grid",
            run: () => ctx.setView("grid"),
          },
          ...(ctx.view === "grid"
            ? (["sm", "md", "lg"] as const).map((size) => ({
                key: `tile-${size}`,
                label: `${TILE_NAMES[size]} tiles`,
                checked: ctx.tile === size,
                run: () => ctx.setTile(size),
              }))
            : []),
          {
            key: "hidden",
            label: "Hidden files",
            checked: ctx.showHidden,
            run: () => ctx.setShowHidden(!ctx.showHidden),
          },
        ],
      },
      {
        key: "sort",
        label: "Sort by",
        submenu: SORT_KEYS.map((key) => ({
          key: `sort-${key.id}`,
          label:
            ctx.sort.key === key.id
              ? `${key.label} ${ctx.sort.dir === "asc" ? "↑" : "↓"}`
              : key.label,
          checked: ctx.sort.key === key.id,
          run: () =>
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
              key: "colour-all",
              label: "Colour all folders",
            },
          ]
        : []),
    ],
    filesVerbs,
  ]
  return { background, more }
}
