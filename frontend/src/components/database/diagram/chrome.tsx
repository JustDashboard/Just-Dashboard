"use client"

import { useEffect, useId, useRef, useState } from "react"
import {
  Crosshair,
  Fingerprint,
  Key,
  Linked,
  LockClosed,
  MoreHorizontal,
  Trash,
} from "@/components/icons"
import { relativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { IconAction } from "@/components/icon-action"
import { KeyHint } from "@/components/keycaps"
import { ARROW_CAPS } from "@/components/map/canvas-keys"
import { Field } from "@/components/form"
import { Modal } from "@/components/modal"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useSurfaceFocusReturn } from "@/components/database/schema/focus"
import { NameMark } from "@/components/database/kit/marks"
import type { MemoryStatus } from "@/components/database/diagram/memory"

/** Whether the arrangement is kept, in a word the operator can trust. */
export function Saved({
  status,
  updatedAt,
  arranged,
}: {
  status: MemoryStatus
  updatedAt?: string
  arranged: boolean
}) {
  let text: string | null = null
  if (status === "saving") text = "Saving…"
  else if (status === "unsaved") text = "Not saved yet"
  else if (status === "failed") text = "Not saved"
  else if (status === "local") text = arranged ? "Kept in this browser" : null
  else if (status === "saved") text = updatedAt ? `Saved ${relativeTime(updatedAt)}` : null
  return (
    <span
      aria-live="polite"
      className={cn(
        "text-hint whitespace-nowrap max-md:hidden",
        // A save that failed is a reading of state; the rest are quiet facts.
        status === "failed" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {text}
    </span>
  )
}

// Under a finger the buttons fill the glass: a bar over the canvas and one below
// it both fit the hundred pixels a short phone leaves the diagram.
const HOLD =
  "pointer-events-auto glass-bar flex max-w-full min-w-0 items-center gap-0.5 rounded-full p-1 pointer-coarse:p-0 [&>button]:rounded-full pointer-coarse:[&>button]:h-11"

/**
 * What the canvas is held to, said where it is and undone by pressing it:
 * the table it is focused on, and a layout that is locked.
 */
export function CanvasHolds({
  focus,
  locked,
  onClear,
  onUnlock,
  onMenu,
  relation,
}: {
  /** The focused table's name, as the canvas says it. */
  focus: string | null
  locked: boolean
  onClear: () => void
  onUnlock: () => void
  onMenu: (trigger: HTMLButtonElement) => void
  relation?: { from: string; to: string; description: string; open: () => void }
}) {
  if (!focus && !locked && !relation) return null
  return (
    <div className="pointer-events-none absolute top-3 left-3 flex max-w-[calc(100%-7rem)] flex-wrap items-center gap-2 pointer-coarse:top-1 pointer-coarse:max-w-[calc(100%-8rem)]">
      {!focus && relation && (
        <div className={HOLD}>
          <Button
            size="xs"
            variant="ghost"
            className="max-w-full min-w-0 font-id"
            aria-label={`Inspect relation from ${relation.from} to ${relation.to}`}
            title={relation.description}
            onClick={relation.open}
          >
            <span className="min-w-0 truncate">{relation.from}</span>
            <span aria-hidden>→</span>
            <span className="min-w-0 truncate">{relation.to}</span>
          </Button>
        </div>
      )}
      {focus && (
        <div className={HOLD}>
          <Button
            size="xs"
            variant="ghost"
            className="max-w-64 min-w-0 shrink"
            title={focus}
            onClick={onClear}
          >
            <Crosshair className="size-3" />
            <span className="min-w-0 truncate font-id">{focus}</span>
            <span className="text-muted-foreground">· clear</span>
          </Button>
          <IconAction
            size="icon-xs"
            className="shrink-0 pointer-coarse:w-11"
            label={`Actions for selected ${focus}`}
            onClick={(event) => onMenu(event.currentTarget)}
            // Focus the menu hands back does not open the label again: on a phone it lies over
            // the panes above and takes their press.
            onFocus={(event) => {
              if (!event.relatedTarget || event.relatedTarget.closest("[role=menu]"))
                event.preventDefault()
            }}
          >
            <MoreHorizontal />
          </IconAction>
        </div>
      )}
      {locked && (
        <div className={HOLD}>
          <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={onUnlock}>
            <LockClosed className="size-3" />
            Locked · unlock
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * The diagram's keys, as caps, at the foot of its inspector — where the map
 * says its own. A key means nothing under a finger, so a touch screen is not
 * shown them.
 */
export function KeyLegend() {
  return (
    <div
      data-slot="diagram-keys"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 text-hint text-muted-foreground pointer-coarse:hidden"
    >
      <KeyHint keys="F">Fit</KeyHint>
      <KeyHint keys="/">Find</KeyHint>
      <KeyHint keys="I">Panel</KeyHint>
      <KeyHint keys="H">Hide</KeyHint>
      <KeyHint keys="↵">Pick</KeyHint>
      <KeyHint keys="Esc">Let go</KeyHint>
      {/* The arrows slide the canvas until Enter picks a table, then move
          the tables picked, as on the server map; Shift's longer step is
          said in the legend, which wraps, not only in a title. */}
      <KeyHint keys={ARROW_CAPS}>Slide, move</KeyHint>
      <KeyHint keys="Shift">Longer step</KeyHint>
    </div>
  )
}

/** How many schemas the legend names before it counts the rest. */
const SCHEMAS_NAMED = 4

/**
 * What the three marks beside a column mean — and, in a picture of several
 * schemas, which hue is which schema's.
 */
export function Legend({ schemas }: { schemas?: readonly string[] }) {
  return (
    <div className="glass-bar pointer-events-none absolute right-3 bottom-3 flex max-w-[calc(100%-17rem)] flex-wrap items-center justify-end gap-x-3 gap-y-1 rounded-full px-3.5 py-1.5 text-micro text-muted-foreground max-md:hidden">
      <span className="flex items-center gap-1">
        <Key className="size-3 text-chart-2" /> primary key
      </span>
      <span className="flex items-center gap-1">
        <Linked className="size-3 text-chart-1" /> foreign key
      </span>
      <span className="flex items-center gap-1">
        <Fingerprint className="size-3 text-muted-foreground/60" /> unique
      </span>
      {schemas && schemas.length > 1 && (
        <>
          <span aria-hidden className="h-3 w-px bg-border" />
          {schemas.slice(0, SCHEMAS_NAMED).map((schema) => (
            <span key={schema} className="flex min-w-0 items-center gap-1 font-id">
              <NameMark name={schema} />
              <span className="max-w-28 truncate">{schema}</span>
            </span>
          ))}
          {schemas.length > SCHEMAS_NAMED && (
            <span className="numeric">+{schemas.length - SCHEMAS_NAMED}</span>
          )}
        </>
      )}
    </div>
  )
}

/**
 * A note on a table. What was typed is not lost to a slip: Escape and a press
 * outside ask before they discard a changed note, and while they are asking
 * either means "keep editing"; Cancel closes at once. The table is named as
 * the picture names it — with its schema where the picture holds several.
 */
export function NoteDialog({
  name,
  initial,
  returnTo,
  onClose,
  onSave,
}: {
  /** The table, as the canvas says it. */
  name: string
  initial: string
  /** The control the keyboard goes back to: the table's own button on the canvas. */
  returnTo: () => HTMLElement | null
  onClose: () => void
  onSave: (text: string) => void
}) {
  const id = useId()
  const [text, setText] = useState(initial)
  const [asking, setAsking] = useState(false)
  const dirty = text.trim() !== initial.trim()
  useSurfaceFocusReturn(true, returnTo)
  // The question takes the keyboard, and hands it back to the note.
  const keep = useRef<HTMLButtonElement>(null)
  const note = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!asking) return
    keep.current?.focus()
    const field = note.current
    return () => field?.focus()
  }, [asking])
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (open) return
        if (asking) setAsking(false)
        else if (dirty) setAsking(true)
        else onClose()
      }}
      size="sm"
      title={initial ? "Edit note" : "Add a note"}
      description={`A short note about ${name}, shown on the diagram and kept with it.`}
      footer={
        asking ? (
          <>
            <p role="alert" className="mr-auto min-w-0 text-body">
              Close and lose what you typed?
            </p>
            <Button ref={keep} variant="outline" onClick={() => setAsking(false)}>
              Keep editing
            </Button>
            <Button variant="destructive" onClick={onClose}>
              Discard
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => onSave(text)} disabled={!dirty || !text.trim()}>
              Save note
            </Button>
          </>
        )
      }
    >
      <Field
        label={
          <>
            Note on <span className="font-id">{name}</span>
          </>
        }
        htmlFor={`${id}-note`}
        hint="One line shows on the table; the whole note is in the inspector."
      >
        <Textarea
          ref={note}
          id={`${id}-note`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="min-h-24"
          placeholder="What this table is for, who writes to it, what to be careful of…"
          autoFocus
        />
      </Field>
      {initial && !asking && (
        <Button
          variant="ghost"
          className="justify-self-start text-destructive"
          onClick={() => onSave("")}
        >
          <Trash />
          Remove note
        </Button>
      )}
    </Modal>
  )
}
