"use client"

import { useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react"
import { notify } from "@/lib/toast"
import type { FileEntry } from "@/lib/types"
import { filesOwnKeyboard, isTypingTarget, keepsOwnKeys } from "@/components/files/keyboard"
import { filesKey, type MoveKey } from "@/components/files/keymap"
import type { FileSearchMode } from "@/components/files/quick-open"
import {
  pastedFileName,
  pastedTextName,
  readPaste,
  writeClip,
  type HeldClip,
} from "@/components/files/os-clipboard"
import { collectTransfer, type Incoming } from "@/components/files/uploads"
import type { ActiveEntry } from "@/components/files/use-file-operations"
import type { ViewMode } from "@/components/files/file-manager-parts"

export type KeysContext = {
  path: string | null
  entries: FileEntry[]
  activeEntry: FileEntry | null
  selected: Set<string>
  clip: HeldClip | null
  setClip: Dispatch<SetStateAction<HeldClip | null>>
  canWrite: boolean
  canDestruct: boolean
  navigation: { back: () => void; forward: () => void; canBack: boolean; canForward: boolean }
  up: string | null
  view: ViewMode
  nameTyping: RefObject<{ query: string; time: number; dir: string | null }>
  pendingClip: RefObject<HeldClip | null>
  pendingPaste: RefObject<boolean>
  anchor: RefObject<string | null>
  listingElement: RefObject<HTMLDivElement | null>
  search: (mode: FileSearchMode) => void
  reload: () => void
  navigate: (path: string) => void
  setShowHidden: Dispatch<SetStateAction<boolean>>
  toggleSelected: (entry: FileEntry, on: boolean) => void
  setSelected: (paths: Set<string>) => void
  clearSelection: () => void
  setActive: Dispatch<SetStateAction<ActiveEntry>>
  openEntry: (entry: FileEntry) => void
  viewEntry: (entry: FileEntry) => void
  moveActive: (key: MoveKey, extend: boolean) => void
  focusEntry: (entry: FileEntry) => void
  showShortcuts: () => void
  ops: {
    newFolder: () => void
    cutCopy: (mode: "cut" | "copy", paths: string[]) => void
    paste: (held?: HeldClip | null) => Promise<void>
    rename: (entry: FileEntry) => void
    bulkDelete: (permanent?: boolean) => void
    deleteEntry: (entry: FileEntry, permanent?: boolean) => void
    handleIncoming: (incoming: Incoming[], dir: string) => Promise<void>
  }
}

/**
 * The listing's keys, and the system clipboard's copy, cut and paste.
 *
 * The listeners are bound once and read the page as it was last drawn, so a
 * key is always answered for what is on screen: the view as well as the
 * folder, its selection and the page's verbs. They were once swapped in
 * whenever the listed state changed, and the first arrow after a list/grid
 * switch, which changes none of it, still moved as in the old view.
 *
 * A layout effect keeps that reading current, so the listener that answers a
 * key is always the one for the folder on screen: as a passive effect it was
 * swapped in after paint, and an Alt+→ pressed the moment Alt+← had drawn the
 * previous folder still read the old history position and went nowhere.
 */
export function useFilesKeys(context: KeysContext) {
  const drawn = useRef(context)
  useLayoutEffect(() => {
    drawn.current = context
  })
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const ctx = drawn.current
      const { path, entries, activeEntry, selected, clip, canWrite, canDestruct, navigation } = ctx
      const { up, view, nameTyping, pendingClip, pendingPaste, anchor, listingElement, ops } = ctx
      const { reload, navigate, setSelected, clearSelection, setActive } = ctx
      const owned = filesOwnKeyboard(event)
      const typing = owned && isTypingTarget(event.target)
      const plain = !(event.metaKey || event.ctrlKey || event.altKey)
      const { prevent, action } = filesKey(
        {
          key: event.key,
          code: event.code,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          owned,
          typing,
          // The keymap reads this only for an unmodified key the listing owns.
          onControl: owned && !typing && plain && keepsOwnKeys(event.target),
        },
        {
          path,
          entries,
          active: activeEntry,
          selected,
          clipHeld: !!clip,
          canWrite,
          canDestruct,
          canBack: navigation.canBack,
          canForward: navigation.canForward,
          up,
          view,
          typed: nameTyping.current,
          now: performance.now(),
        },
      )
      if (prevent) event.preventDefault()
      switch (action?.kind) {
        case "search":
          ctx.search(action.mode)
          break
        case "reload":
          reload()
          break
        case "back":
          navigation.back()
          break
        case "forward":
          navigation.forward()
          break
        case "up":
          navigate(action.path)
          break
        case "new-folder":
          ops.newFolder()
          break
        case "toggle-hidden":
          ctx.setShowHidden((previous) => !previous)
          break
        case "toggle":
          ctx.toggleSelected(action.entry, action.on)
          break
        case "select-all":
          setSelected(new Set(action.paths))
          break
        // The clipboard event the shortcut causes takes what is held; the timer covers a browser
        // that sends none.
        case "hold-clip": {
          const held = action.clip
          pendingClip.current = held
          setTimeout(() => {
            if (pendingClip.current !== held) return
            pendingClip.current = null
            ops.cutCopy(held.mode, held.paths)
          })
          break
        }
        case "hold-paste":
          pendingPaste.current = true
          setTimeout(() => {
            if (!pendingPaste.current) return
            pendingPaste.current = false
            void ops.paste()
          })
          break
        case "escape":
          nameTyping.current.query = ""
          if (action.clear === "selection") {
            clearSelection()
            setActive({ dir: path ?? "/", entry: null })
            listingElement.current?.focus({ preventScroll: true })
          } else if (action.clear === "clip") ctx.setClip(null)
          break
        case "rename":
          ops.rename(action.entry)
          break
        case "delete-selected":
          ops.bulkDelete(action.permanent)
          break
        case "delete":
          ops.deleteEntry(action.entry, action.permanent)
          break
        case "open":
          ctx.openEntry(action.entry)
          break
        case "view":
          ctx.viewEntry(action.entry)
          break
        case "move":
          ctx.moveActive(action.key, action.extend)
          break
        case "shortcuts":
          ctx.showShortcuts()
          break
        case "find":
          nameTyping.current = action.typed
          if (action.entry) {
            anchor.current = action.entry.path
            ctx.focusEntry(action.entry)
          }
      }
    }
    const onClipWrite = (event: ClipboardEvent) => {
      const { pendingClip, ops } = drawn.current
      const held = pendingClip.current
      if (!held || !event.clipboardData) return
      pendingClip.current = null
      event.preventDefault()
      writeClip(event.clipboardData, held)
      ops.cutCopy(held.mode, held.paths)
    }
    const onPaste = (event: ClipboardEvent) => {
      const { pendingPaste, path, clip, ops } = drawn.current
      if (!pendingPaste.current || !path) return
      pendingPaste.current = false
      const pasted = readPaste(event.clipboardData, clip)
      if (!pasted) return
      event.preventDefault()
      const dir = path
      const at = new Date()
      if (pasted.kind === "paths") void ops.paste(pasted.clip)
      else if (pasted.kind === "locations") {
        notify.warning("The browser passed on where the files are, not the files", {
          description: "Drag them onto the listing, or use Upload, to send them.",
        })
      } else if (pasted.kind === "text") {
        const name = pastedTextName(at)
        const file = new File([pasted.text], name, { type: "text/plain" })
        void ops.handleIncoming([{ file, rel: name }], dir)
      } else {
        // Read now: the clipboard's files are gone once this event returns.
        void collectTransfer(event.clipboardData!).then((incoming) => {
          if (incoming.length === 0) {
            notify.warning("Nothing on the clipboard can be pasted here", {
              description: "A copied folder cannot be pasted; drag it onto the listing instead.",
            })
            return
          }
          return ops.handleIncoming(
            incoming.map((item) => {
              const name = pastedFileName(item.file.name, item.file.type, at)
              if (name === item.file.name) return item
              return { file: new File([item.file], name, { type: item.file.type }), rel: name }
            }),
            dir,
          )
        })
      }
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("copy", onClipWrite)
    window.addEventListener("cut", onClipWrite)
    window.addEventListener("paste", onPaste)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("copy", onClipWrite)
      window.removeEventListener("cut", onClipWrite)
      window.removeEventListener("paste", onPaste)
    }
  }, [])
}
