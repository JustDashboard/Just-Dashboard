"use client"

import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  FolderOpen,
  GridSquare,
  ListUnordered,
  Location,
  MagnifyingGlass,
  PreviewDocument,
  RefreshClockwise,
  SidebarLeftClose,
  SidebarLeftOpen,
  SidebarRightClose,
  SidebarRightOpen,
  Star,
  StarFill,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import { fieldSurface } from "@/components/ui/input"
import type { FileEntry, FilePlaces } from "@/lib/types"
import { PaneHeader } from "@/components/panel"
import { GitHubAccountControl } from "@/components/git/github-account"
import { FolderIcon, FolderSwatch, type FolderColour } from "@/components/file-icon"
import { FolderColourMenu } from "@/components/files/folder-colour"
import type { TileSize } from "@/components/files/grid-view"
import { PathBar } from "@/components/files/path-bar"
import { PlacesMenu } from "@/components/files/places-menu"
import { StripGroup } from "@/components/files/strip"
import { JOINED_PART } from "@/components/joined-bar"
import { KEYCAP } from "@/components/keycaps"
import type { FileSearchMode } from "@/components/files/quick-open"
import { homeFor } from "@/components/files/search"
import { VerbMenu, type MenuVerb } from "@/components/verbs"
import type { DropMode } from "@/components/files/dnd"
import type { ScopeRoot } from "@/components/files/scope"
import {
  ArrangeMenu,
  NewMenu,
  UploadMenu,
  type Sort,
  type ViewMode,
} from "@/components/files/file-manager-parts"
import { IconAction } from "@/components/icon-action"
import { Segments } from "@/components/segments"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

export type StripProps = {
  /** Set when the manager is held inside one place (`scope.ts`). */
  root: ScopeRoot | null
  places: FilePlaces | undefined
  recent: string[]
  path: string | null
  here: FileEntry | null
  canWrite: boolean
  compact: boolean
  showSidebar: boolean
  setShowSidebar: (v: boolean) => void
  showInspector: boolean
  setShowInspector: (v: boolean) => void
  navigation: {
    back: () => void
    forward: () => void
    canBack: boolean
    canForward: boolean
  }
  navigate: (path: string) => void
  up: string | null
  reload: () => void
  defaultColour: FolderColour | undefined
  setDefaultColour: (colour: FolderColour) => void
  starred: boolean
  toggleStar: (dir: string, name: string) => void
  search: (mode: FileSearchMode) => void
  view: ViewMode
  setView: (v: ViewMode) => void
  sort: Sort
  setSort: (s: Sort) => void
  showHidden: boolean
  setShowHidden: (v: boolean) => void
  tile: TileSize
  setTile: (v: TileSize) => void
  newFolder: () => void
  newFile: () => void
  newSymlink: () => void
  fetchLink: () => void
  uploadFiles: () => void
  uploadFolder: () => void
  moreVerbs: MenuVerb[][]
  dropInto?: (paths: string[], dir: string, mode: DropMode) => void
  dropFilesInto?: (transfer: DataTransfer, dir: string) => void
  /** The embed's way out to the Files page, at the folder open. */
  openInFiles?: () => void
}

/**
 * Every control in the strip has a face, and the faces come in groups: the
 * way back and forward, where you are, finding, how the folder is drawn, and
 * what you can make here. It used to be a row of bare glyphs with three boxed
 * controls dropped among them, so nothing said which buttons belonged
 * together and the boxed ones read as the only ones that were buttons.
 *
 * In one pane the strip has Back, the path, Find, New and a button for the
 * rest. When text grows, the parent becomes a grid. The path and Search
 * span two columns each, so Find cannot squeeze the current folder out.
 * Those spans are inert when the same strip is one flex row.
 *
 * Held inside a place, the strip keeps what works there: the places menu, the
 * star, the colour for every folder and the GitHub account are the Files
 * page's, and the path cannot be typed past the place's top.
 */
export function FileManagerStrip(props: StripProps) {
  const { root, path, here, canWrite, navigation, compact } = props
  const wideOnly = compact ? "hidden" : undefined
  // Held in a place, the strip stands on that page's inset, which leaves the
  // narrowest phone no room for the path beside the buttons.
  const held = Boolean(root)
  return (
    <PaneHeader
      className={cn(
        "gap-x-2 gap-y-1.5 px-[var(--tool-inset,0.5rem)] py-1.5",
        // A path must still have room for a folder and its menu after text grows.
        compact
          ? cn(
              "pointer-coarse:gap-x-1 pointer-coarse:px-[var(--tool-inset,0.375rem)]",
              held
                ? "@max-[21rem]/files:grid @max-[21rem]/files:compact-toolbar @max-[21rem]/files:grid-cols-start-main-end @max-[21rem]/files:[--control-compact:max(44px,1.5rem)]"
                : "@max-xs/files:grid @max-xs/files:compact-toolbar @max-xs/files:grid-cols-start-main-end @max-xs/files:[--control-compact:max(44px,1.5rem)]",
            )
          : "flex-wrap",
      )}
    >
      <IconAction
        variant="outline"
        label={props.showSidebar ? "Hide the sidebar" : "Show the sidebar"}
        aria-pressed={props.showSidebar}
        className={wideOnly}
        onClick={() => props.setShowSidebar(!props.showSidebar)}
      >
        {props.showSidebar ? <SidebarLeftClose /> : <SidebarLeftOpen />}
      </IconAction>
      {/* The sidebar lists the places; put away at a desk, the same
          list sits behind this button. A phone has them as a pane. */}
      {!root && (
        <div className={props.showSidebar ? "hidden" : wideOnly}>
          <PlacesMenu
            places={props.places}
            recent={props.recent}
            current={path ?? "/"}
            onPick={props.navigate}
          >
            {/* eslint-disable-next-line retired-apis/retired -- a trigger's child: PlacesMenu hands it to DropdownMenuTrigger asChild */}
            <Button size="icon-sm" variant="outline" aria-label="Places">
              <Location className="size-3.5" />
            </Button>
          </PlacesMenu>
        </div>
      )}

      <StripGroup
        label="Folder navigation"
        className={cn(compact && "[&>:first-child]:rounded-full")}
      >
        <IconAction
          label="Back to previous folder"
          className={JOINED_PART}
          disabled={!navigation.canBack}
          onClick={navigation.back}
        >
          <ArrowLeft />
        </IconAction>
        <IconAction
          label="Forward to next folder"
          className={cn(JOINED_PART, wideOnly)}
          disabled={!navigation.canForward}
          onClick={navigation.forward}
        >
          <ArrowRight />
        </IconAction>
        <IconAction
          label="Go to parent folder"
          className={cn(JOINED_PART, wideOnly)}
          disabled={!props.up}
          onClick={() => props.up && props.navigate(props.up)}
        >
          <ArrowUp />
        </IconAction>
        <IconAction label="Refresh" className={cn(JOINED_PART, wideOnly)} onClick={props.reload}>
          <RefreshClockwise />
        </IconAction>
      </StripGroup>

      {/* Where you are, drawn as the field it turns into on Ctrl+L: the
          folder's colour at its head, the crumbs, and the star at its
          end, because starring is a fact about this path. */}
      <div
        className={cn(
          fieldSurface,
          "flex h-(--control-compact) min-w-0 flex-1 basis-0 items-center gap-0.5 rounded-lg px-0.5 focus-ring-within transition-[background-color,border-color] duration-fast",
          compact ? "col-span-2" : "basis-64 pointer-coarse:basis-80 pointer-coarse:gap-1",
        )}
      >
        {here &&
          (canWrite && !root ? (
            <FolderColourMenu
              value={props.defaultColour ?? "blue"}
              onPick={(c) => props.setDefaultColour(c)}
              label="Colour all folders"
            >
              <button
                type="button"
                aria-label="Colour all folders"
                className={cn(
                  "hit-area inline-flex size-7 shrink-0 items-center justify-center rounded-full focus-ring-inset transition-colors hover:bg-fill pointer-coarse:size-10",
                  wideOnly,
                )}
              >
                <FolderSwatch colour={props.defaultColour ?? "blue"} className="size-4" />
              </button>
            </FolderColourMenu>
          ) : (
            <span
              className={cn("inline-flex size-7 shrink-0 items-center justify-center", wideOnly)}
            >
              <FolderIcon name={here.name} path={here.path} className="size-4" />
            </span>
          ))}
        <PathBar
          path={path ?? root?.path ?? "/"}
          compact={compact}
          home={root ? undefined : homeFor(path ?? "/", props.places)}
          root={root ?? undefined}
          onNavigate={props.navigate}
          onDropPaths={props.dropInto}
          onDropFiles={props.dropFilesInto}
          className="min-w-0 flex-1"
        />
        {canWrite && here && !root && (
          <IconAction
            label={props.starred ? "Unstar this folder" : "Star this folder"}
            aria-pressed={props.starred}
            className={cn("focus-ring-inset pointer-fine:size-7", wideOnly)}
            onClick={() => props.toggleStar(here.path, here.name)}
          >
            {props.starred ? <StarFill className="text-warning" /> : <Star />}
          </IconAction>
        )}
      </div>

      <StripGroup
        label="Search"
        className={cn(compact && "col-span-2 justify-self-start [&>:first-child]:rounded-full")}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={compact ? "Find files" : undefined}
              aria-keyshortcuts="Control+P Meta+P"
              className={cn(
                "h-full gap-2 rounded-none font-normal text-muted-foreground focus-ring-inset hover:text-foreground",
                compact
                  ? cn(
                      "w-(--control-compact) has-[>svg]:px-0",
                      held
                        ? "@max-[21rem]/files:w-auto @max-[21rem]/files:px-1.5!"
                        : "@max-xs/files:w-auto @max-xs/files:px-1.5!",
                    )
                  : "w-44 pointer-coarse:w-auto",
              )}
              onClick={() => props.search("names")}
            >
              <MagnifyingGlass className="size-4 shrink-0" />
              <span
                className={cn(
                  "flex-1 text-left",
                  held ? "@max-[21rem]/files:inline" : "@max-xs/files:inline",
                  wideOnly,
                )}
              >
                Find files
              </span>
              <kbd className={cn(KEYCAP, "font-normal pointer-coarse:sr-only", wideOnly)}>
                Ctrl P
              </kbd>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Find files by name · Ctrl+P / ⌘P</TooltipContent>
        </Tooltip>
        <IconAction
          label="Search inside files"
          className={cn(JOINED_PART, wideOnly)}
          onClick={() => props.search("content")}
        >
          <PreviewDocument />
        </IconAction>
      </StripGroup>

      <div className={cn("flex shrink-0 items-center gap-2", wideOnly)}>
        <Segments
          label="View"
          value={props.view}
          onChange={props.setView}
          className="[&_[data-slot=toggle-group-item]]:px-2"
          options={[
            { value: "list", ariaLabel: "Details", label: <ListUnordered className="size-3.5" /> },
            { value: "grid", ariaLabel: "Tiles", label: <GridSquare className="size-3.5" /> },
          ]}
        />
        <ArrangeMenu
          sort={props.sort}
          setSort={props.setSort}
          showHidden={props.showHidden}
          setShowHidden={props.setShowHidden}
          tile={props.tile}
          setTile={props.setTile}
          grid={props.view === "grid"}
        />
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-2">
        {/* Edits made here are committed somewhere else, so the account
            those commits will carry belongs on this page too. */}
        {!root && (
          <div className="hidden md:contents">
            <GitHubAccountControl compact="avatar" />
          </div>
        )}
        {props.openInFiles && (
          <IconAction
            variant="outline"
            label="Open in Files"
            className={wideOnly}
            onClick={props.openInFiles}
          >
            <FolderOpen />
          </IconAction>
        )}
        {canWrite && (
          <>
            <NewMenu
              onFolder={props.newFolder}
              onFile={props.newFile}
              onSymlink={props.newSymlink}
              onLink={props.fetchLink}
            />
            {/* Held inside another page, the blue is that page's to give. */}
            <UploadMenu
              variant={props.root ? "outline" : "default"}
              className={wideOnly}
              onFiles={props.uploadFiles}
              onFolder={props.uploadFolder}
            />
          </>
        )}
        <IconAction
          variant="outline"
          label={props.showInspector ? "Hide the details" : "Show the details"}
          aria-pressed={props.showInspector}
          className={wideOnly}
          onClick={() => props.setShowInspector(!props.showInspector)}
        >
          {props.showInspector ? <SidebarRightClose /> : <SidebarRightOpen />}
        </IconAction>
        {compact && (
          <VerbMenu label="More" phoneTitle="Files" variant="outline" groups={props.moreVerbs} />
        )}
      </div>
    </PaneHeader>
  )
}
