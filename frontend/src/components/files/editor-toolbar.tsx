"use client"

import { useRef } from "react"
import { useColumnWidth } from "@/hooks/use-column-width"
import { useBelow } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"
import {
  ArrowLeftRight,
  CodeWrap,
  CornerUpLeft,
  CornerUpRight,
  External,
  Fullscreen,
  FullscreenClose,
  Location,
  MagnifyingGlass,
  RotateCounterClockwise,
  Sparkles,
} from "@/components/icons"
import type { EditorCommands } from "@/components/code-editor"
import { IconAction } from "@/components/icon-action"
import { VerbMenu } from "@/components/verbs"
import { StripGroup } from "@/components/files/strip"
import { JOINED_PART } from "@/components/joined-bar"
import { Button } from "@/components/ui/button"
import { MenuItemText } from "@/components/ui/menu-item-text"
import {
  DropdownMenuBranch,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { Select, SelectItem } from "@/components/ui/select"

const FONT = { min: 10, max: 22 }
const INDENTS = ["2", "4", "8"]

/**
 * The editor's commands, grouped the way the Files strip groups its own.
 *
 * They were a dozen equal grey controls in a row — two words, six bare
 * glyphs, A− and A+, two selects and another word — so nothing said which
 * belonged together, and on a phone the row wrapped to three above five lines
 * of code. Now each idea is one edge (`StripGroup`): finding, the way back
 * and forward through your own edits, how the text is drawn, and what you
 * have changed. What is set once and left — the text size, the indent — and
 * the palette of everything else are words in the menu at the end.
 *
 * Below `lg` the strip is one row: the language, find, undo and redo, and the
 * menu, which then also holds the groups there was no room to draw. A control
 * that only applies sometimes (review, discard) is drawn disabled rather than
 * arriving, so typing the first character does not move the row.
 */
export function EditorToolbar({
  loading,
  language,
  languages,
  onLanguage,
  commands,
  canEdit,
  dirty,
  wrap,
  onWrap,
  minimap,
  onMinimap,
  fontSize,
  onFontSize,
  indent,
  onIndent,
  onFormat,
  reviewing,
  onReview,
  onRevert,
  fullscreen,
  onFullscreen,
  onOpenFull,
}: {
  /** The file is still being read: the row is drawn, and waits. */
  loading?: boolean
  language: string | undefined
  languages: string[]
  onLanguage: (language: string) => void
  /** The editor's own actions, once it has mounted. */
  commands: EditorCommands | undefined
  canEdit: boolean
  dirty: boolean
  wrap: boolean
  onWrap: (wrap: boolean) => void
  minimap: boolean
  onMinimap: (minimap: boolean) => void
  fontSize: number
  onFontSize: (size: number) => void
  indent: string
  onIndent: (indent: string) => void
  onFormat: () => void
  reviewing: boolean
  onReview: (reviewing: boolean) => void
  onRevert: () => void
  /** A sheet can take the whole window; a page already has it. */
  fullscreen?: boolean
  onFullscreen?: (fullscreen: boolean) => void
  /** A sheet can hand its draft to the page. */
  onOpenFull?: () => void
}) {
  // A command that puts the caret somewhere (the find box, the palette) runs
  // once the menu has closed. Run from the item, the menu's own return of
  // focus to its button lands afterwards and shuts what was just opened.
  const afterClose = useRef<(() => void) | null>(null)
  const replace = () => commands?.run("editor.action.startFindReplaceAction")
  // More commands opens in a portal. Measure the strip once so that it
  // and the menu agree where Replace, formatting and review are available.
  const [row, width] = useColumnWidth("rem")
  const compact = useBelow("lg") || (!onOpenFull && width > 0 && width < 45)

  const toolbar = (
    <div
      ref={row}
      data-slot="editor-toolbar"
      className="flex min-w-0 flex-1 items-center gap-2 lg:flex-wrap max-sm:pointer-coarse:gap-1"
    >
      <Select
        value={language}
        onValueChange={onLanguage}
        disabled={loading}
        size="sm"
        aria-label="File language"
        className="w-32 min-w-16 shrink text-body max-lg:w-36 max-sm:pointer-coarse:gap-1 max-sm:pointer-coarse:has-[>svg]:px-1.5"
        contentClassName="[--menu-limit:--spacing(72)]"
      >
        {languages.map((lang) => (
          <SelectItem key={lang} value={lang} className="text-xs">
            {lang}
          </SelectItem>
        ))}
      </Select>

      <StripGroup label="Find in this file">
        <Button
          size="sm"
          variant="ghost"
          aria-label="Find"
          disabled={!commands}
          // Its word on a phone, and only its glyph where even that has no room.
          className="h-full rounded-none px-2.5 focus-ring-inset @max-xs/editor:w-(--control-compact) @max-xs/editor:has-[>svg]:px-0 max-lg:@min-xs/editor:has-[>svg]:px-3"
          onClick={() => commands?.run("actions.find")}
        >
          <MagnifyingGlass className="size-3.5 max-lg:hidden @max-xs/editor:inline!" />
          <span className="@max-xs/editor:hidden">Find</span>
        </Button>
        {canEdit && !compact && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!commands}
            className="h-full rounded-none px-2.5 focus-ring-inset"
            onClick={replace}
          >
            Replace
          </Button>
        )}
      </StripGroup>

      {/* A reader has nothing to take back, so is not shown two dead arrows. */}
      {canEdit && (
        <StripGroup label="History">
          <IconAction
            label="Undo"
            className={JOINED_PART}
            disabled={!commands}
            onClick={() => commands?.undo()}
          >
            <CornerUpLeft />
          </IconAction>
          <IconAction
            label="Redo"
            className={JOINED_PART}
            disabled={!commands}
            onClick={() => commands?.redo()}
          >
            <CornerUpRight />
          </IconAction>
        </StripGroup>
      )}

      {!compact && (
        <StripGroup label="How the text is drawn">
          <IconAction
            label="Wrap long lines"
            aria-pressed={wrap}
            className={JOINED_PART}
            onClick={() => onWrap(!wrap)}
          >
            <CodeWrap />
          </IconAction>
          <IconAction
            label="Minimap"
            aria-pressed={minimap}
            className={JOINED_PART}
            onClick={() => onMinimap(!minimap)}
          >
            <Location />
          </IconAction>
        </StripGroup>
      )}

      {canEdit && !compact && (
        <StripGroup label="Your changes">
          <IconAction
            label="Format this document"
            className={JOINED_PART}
            disabled={!commands}
            onClick={onFormat}
          >
            <Sparkles />
          </IconAction>
          <IconAction
            label={reviewing ? "Back to editing" : "Review the changes before saving"}
            aria-pressed={reviewing}
            className={cn(JOINED_PART, reviewing && onOpenFull && "phone-screen:hidden")}
            disabled={!dirty}
            onClick={() => onReview(!reviewing)}
          >
            <ArrowLeftRight />
          </IconAction>
          <IconAction
            label="Discard changes and reload from disk"
            className={JOINED_PART}
            disabled={!dirty}
            onClick={onRevert}
          >
            <RotateCounterClockwise />
          </IconAction>
        </StripGroup>
      )}

      {onFullscreen && (
        <IconAction
          variant="outline"
          label={fullscreen ? "Leave full screen" : "Full screen"}
          aria-pressed={fullscreen}
          // Below `lg` the sheet is already the width of the window.
          className="max-lg:hidden"
          onClick={() => onFullscreen(!fullscreen)}
        >
          {fullscreen ? <FullscreenClose /> : <Fullscreen />}
        </IconAction>
      )}

      <VerbMenu
        label="More editor commands"
        phoneTitle="Editor commands"
        variant="outline"
        contentClassName="w-56"
        onCloseAutoFocus={(event) => {
          const run = afterClose.current
          afterClose.current = null
          if (!run) return
          event.preventDefault()
          run()
        }}
      >
        {compact && (
          <>
            {canEdit && (
              <DropdownMenuItem
                disabled={!commands}
                onSelect={() => {
                  afterClose.current = replace
                }}
              >
                Replace
              </DropdownMenuItem>
            )}
            <DropdownMenuCheckboxItem checked={wrap} onCheckedChange={onWrap}>
              Wrap long lines
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={minimap} onCheckedChange={onMinimap}>
              Minimap
            </DropdownMenuCheckboxItem>
            {canEdit && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!commands} onSelect={onFormat}>
                  Format this document
                </DropdownMenuItem>
                <DropdownMenuCheckboxItem
                  checked={reviewing}
                  disabled={!dirty}
                  onCheckedChange={onReview}
                >
                  Review the changes
                </DropdownMenuCheckboxItem>
                <DropdownMenuItem disabled={!dirty} onSelect={onRevert}>
                  Discard changes
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        {/* The size is pressed more than once, so the menu stays for it. */}
        <DropdownMenuItem
          disabled={fontSize <= FONT.min}
          onSelect={(event) => {
            event.preventDefault()
            onFontSize(Math.max(FONT.min, fontSize - 1))
          }}
        >
          Smaller text
          <span className="numeric ml-auto text-hint text-muted-foreground">{fontSize}px</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={fontSize >= FONT.max}
          onSelect={(event) => {
            event.preventDefault()
            onFontSize(Math.min(FONT.max, fontSize + 1))
          }}
        >
          Larger text
        </DropdownMenuItem>
        <DropdownMenuBranch
          title="Indentation"
          className="w-36"
          trigger={
            <MenuItemText inlineHint hint={`${indent} spaces`}>
              Indentation
            </MenuItemText>
          }
        >
          <DropdownMenuRadioGroup value={indent} onValueChange={onIndent}>
            {INDENTS.map((size) => (
              <DropdownMenuRadioItem key={size} value={size}>
                {size} spaces
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuBranch>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!commands}
          onSelect={() => {
            afterClose.current = () => commands?.run("editor.action.quickCommand")
          }}
        >
          Commands
        </DropdownMenuItem>
      </VerbMenu>

      {onOpenFull && (
        <Button
          size="sm"
          variant="outline"
          aria-label="Open full editor"
          className="ml-auto max-lg:w-(--control-compact) max-lg:has-[>svg]:px-0"
          // The draft it hands over is the file's, once there is one.
          disabled={loading}
          onClick={onOpenFull}
        >
          <External className="size-3.5" />
          <span className="max-lg:hidden">Open full editor</span>
        </Button>
      )}
    </div>
  )

  // The sheet also has Open full editor and a gutter for Close. At the
  // narrowest widths let the strip scroll, with room for rings and hit areas.
  return onOpenFull ? (
    <div className="-m-1 min-w-0 flex-1 [scrollbar-width:none] overflow-x-auto p-1">{toolbar}</div>
  ) : (
    toolbar
  )
}
