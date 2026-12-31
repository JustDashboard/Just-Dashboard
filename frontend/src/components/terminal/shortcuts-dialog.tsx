"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Cross, RotateCounterClockwise, Warning } from "@/components/icons"
import { Modal } from "@/components/modal"
import { Notice } from "@/components/state"
import { ShortcutList } from "@/components/keycaps"
import { cn } from "@/lib/utils"
import {
  SHORTCUTS,
  type ShortcutAction,
  type ShortcutSpec,
  bindShortcut,
  chordIsUsable,
  chordOf,
  formatChord,
  isCustomised,
  resetAllShortcuts,
  resetShortcut,
  useKeymap,
} from "@/lib/terminal/keymap"
import { Button } from "@/components/ui/button"
import { IconAction } from "@/components/icon-action"

/**
 * The shortcut sheet, which is also where they are changed.
 *
 * One surface rather than two: a read-only list of chords is a thing people
 * open once, and a settings page they have to go and find is a thing they never
 * open at all. Clicking a chord records the next one pressed, which is the only
 * interaction anybody expects here.
 */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const title = useRef<HTMLSpanElement>(null)
  const map = useKeymap()
  const [recording, setRecording] = useState<ShortcutAction | null>(null)
  const [rejected, setRejected] = useState<string | null>(null)

  const groups = useMemo(() => {
    const out = new Map<string, typeof SHORTCUTS>()
    for (const spec of SHORTCUTS) out.set(spec.group, [...(out.get(spec.group) ?? []), spec])
    return [...out.entries()]
  }, [])

  const change = (next: boolean) => {
    setRecording(null)
    setRejected(null)
    onOpenChange(next)
  }

  useEffect(() => {
    if (!open || !recording) return
    const onKey = (event: KeyboardEvent) => {
      // Every key while recording belongs to the recorder, including the ones
      // the browser wants — otherwise Ctrl+Alt+T would open a terminal in the
      // desktop and never reach the dialog.
      event.preventDefault()
      event.stopPropagation()
      if (event.key === "Escape") {
        setRecording(null)
        setRejected(null)
        return
      }
      const chord = chordOf(event)
      if (!chord) return
      const usable = chordIsUsable(chord)
      if (!usable.ok) {
        setRejected(usable.why ?? "That chord cannot be used here.")
        return
      }
      // A conflict is resolved by taking the binding rather than refusing it:
      // the operator is looking at the list and can see what moved.
      const clash = SHORTCUTS.find((s) => s.action !== recording && map[s.action] === chord)
      if (clash) bindShortcut(clash.action, "")
      bindShortcut(recording, chord)
      setRecording(null)
      setRejected(null)
    }
    window.addEventListener("keydown", onKey, { capture: true })
    return () => window.removeEventListener("keydown", onKey, { capture: true })
  }, [open, recording, map])

  return (
    <Modal
      open={open}
      onOpenChange={change}
      size="lg"
      initialFocus={title}
      title={
        <span ref={title} tabIndex={-1} className="outline-none">
          Keyboard shortcuts
        </span>
      }
      description="Select a shortcut, then press a new key combination. Try Ctrl+Alt or Ctrl+Shift."
      footer={
        <>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setRejected(null)
              setRecording(null)
              resetAllShortcuts()
            }}
          >
            <RotateCounterClockwise className="size-3.5" />
            Reset all
          </Button>
          <Button size="sm" variant="outline" onClick={() => change(false)}>
            Done
          </Button>
        </>
      }
    >
      {rejected && (
        <Notice tone="warning" icon={Warning} live="alert" title={rejected} className="mb-3" />
      )}

      <div className="space-y-4">
        {groups.map(([group, specs]) => (
          <section key={group}>
            <h3 className="mb-1 text-body font-medium">{group}</h3>
            <div className="space-y-0.5">
              {specs.map((spec) => (
                <ShortcutRow
                  key={spec.action}
                  spec={spec}
                  chord={map[spec.action]}
                  recording={recording === spec.action}
                  onRecord={() => {
                    setRejected(null)
                    setRecording(recording === spec.action ? null : spec.action)
                  }}
                />
              ))}
            </div>
          </section>
        ))}
      </div>

      {/* The familiar terminal conventions that are not rebindable, drawn as
          every other shortcut list is. Ctrl stays Ctrl on a Mac: the shell
          hears Ctrl+C, whatever the keyboard. */}
      <ShortcutList
        className="mt-4"
        groups={[
          {
            title: "Mouse and clipboard",
            items: [
              { does: "Scroll back through the session's history", keys: "wheel" },
              { does: "Focus the terminal", keys: "click" },
              { does: "Select text", keys: "drag" },
              {
                does: "Copy the selection, or interrupt when nothing is selected",
                keys: "Ctrl+C",
              },
              { does: "Paste", keys: "Ctrl+V · middle click" },
              { does: "Text size", keys: "Ctrl+wheel" },
            ],
          },
        ]}
      />
    </Modal>
  )
}

function ShortcutRow({
  spec,
  chord,
  recording,
  onRecord,
}: {
  spec: ShortcutSpec
  chord: string
  recording: boolean
  onRecord: () => void
}) {
  const recorder = useRef<HTMLButtonElement>(null)
  const label = recording ? "press a chord" : formatChord(chord)
  // Unbind and Reset disappear on activation. The recorder stays on this row.
  const returnFocus = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail === 0) recorder.current?.focus({ preventScroll: true })
  }

  return (
    <div className="group flex flex-wrap items-center gap-1 rounded-lg px-1.5 py-1 text-xs transition-colors hover:bg-row-hover">
      <span className="min-w-20 flex-1 wrap-anywhere">{spec.label}</span>
      <div className="ml-auto flex max-w-full items-center gap-1">
        {isCustomised(spec.action) && !recording && (
          <IconAction
            type="button"
            reveal
            size="icon-xs"
            label={`Reset ${spec.label}`}
            className="text-muted-foreground hover:text-foreground pointer-coarse:size-11"
            onClick={(event) => {
              returnFocus(event)
              resetShortcut(spec.action)
            }}
          >
            <RotateCounterClockwise />
          </IconAction>
        )}
        {chord && !recording && (
          <IconAction
            type="button"
            reveal
            size="icon-xs"
            label={`Unbind ${spec.label}`}
            className="text-muted-foreground hover:text-destructive pointer-coarse:size-11"
            onClick={(event) => {
              returnFocus(event)
              bindShortcut(spec.action, "")
            }}
          >
            <Cross />
          </IconAction>
        )}
        <Button
          ref={recorder}
          type="button"
          size="xs"
          variant="outline"
          aria-label={`${spec.label}, ${recording || chord ? label : "unbound"}`}
          aria-pressed={recording}
          onClick={onRecord}
          className={cn(
            "h-auto min-h-6 min-w-24 shrink py-0.5 font-id text-hint wrap-anywhere whitespace-normal pointer-coarse:min-h-11",
            !chord && !recording && "text-muted-foreground",
          )}
        >
          {label}
        </Button>
      </div>
    </div>
  )
}
