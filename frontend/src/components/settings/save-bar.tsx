"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { FloatingBar, SaveKey } from "@/components/floating-bar"
import { useWaiting } from "@/components/answered"
import { DiscardDialog } from "@/components/discard-guard"
import { useFocusTrail } from "@/hooks/use-focus-return"
import { useRouteGuard, useUnloadGuard } from "@/hooks/use-route-guard"
import { Button } from "@/components/ui/button"
import { INLINE_LINK } from "@/components/inline-link"
import { keyOwnedElsewhere } from "@/lib/keys"
import { cn } from "@/lib/utils"
import { showFault, useFaultName } from "@/components/settings/save-bar-fault"
import { appliesLine, pendingLine, type SettingApplies } from "@/components/settings/save-bar-words"

/**
 * One Save for a whole settings page, floating at the bottom of the window
 * while anything on the page holds an edit.
 *
 * Every form used to end on its own Save at the fields' right edge, so a page
 * of three forms carried three buttons in three places, and none of them was
 * where the reader's eye was once they had changed something two screens up.
 * Now a form says only whether it is dirty and how to save itself; the bar
 * appears when the first edit lands, counts the edits across the page, names
 * the parts they are in, and Save writes each dirty form in page order. It
 * floats — the one thing on a settings page that does — so it takes a
 * popover's surface and shadow (§2), and it is drawn over the content area
 * rather than the window, so it centres on the column it saves. A column that
 * shares the area with something beside it (a section index) asks for the
 * bar `inline`, and it holds to the foot of that column instead.
 *
 * The forms still save one at a time and each still answers for itself: a
 * refused field says so under the field and its form stays dirty, and the bar
 * stays with what is left. When everything went through it says *Saved* and
 * when it applies, then leaves. ⌘S (Ctrl+S) is Save while the bar is up.
 *
 * What the bar says is one rule, in `save-bar-words.ts`. Its second line is
 * the parts and when their saves take effect, from each form's `applies`
 * (`SettingApplies`: at once, when nginx next reloads, when the server
 * restarts, on the next deployment; a page holding several is told which is
 * soonest and what the rest wait for). A form whose save does something no
 * kind says gives the line in its own words (`note`: "Restarts the
 * dashboard") and may name the command (`verb`: "Apply and restart"); those
 * stand for the whole bar, so a page has one such form, and the note is
 * where that form says why it cannot be saved (the password form's "The new
 * passwords do not match yet"). A form without one is told which field is in
 * the way, by its label, and pressing that goes to the field
 * (`save-bar-fault.ts`).
 *
 * A proxy site's form keeps a bar of its own (`proxy/site-settings.tsx`): it
 * is one draft with two saves whose difference matters (reload or not), where
 * this bar is many forms and one command. The two are one surface,
 * `FloatingBar` (`components/floating-bar.tsx`), which also puts them in the
 * bottom stack, so a dock rises above the bar and a focused field is kept
 * clear of it.
 */

export type { SettingApplies } from "@/components/settings/save-bar-words"

type EntryState = {
  name: string
  dirty: boolean
  changes: number
  saving: boolean
  invalid: boolean
  applies: SettingApplies
  /**
   * The bar's command where pressing it does more than save: "Apply and
   * restart", "Change password". Left out, it is Save.
   */
  verb?: string
  /**
   * When and how the form applies, in the form's own words, where neither
   * kind of `applies` says it: "Restarts the dashboard".
   */
  note?: string
  /**
   * The form's element, where the bar finds the field that holds the save.
   * Left out by a form that is never `invalid`, or says why in its `note`.
   */
  form?: HTMLElement | null
}

type EntryActions = {
  /** Resolves true when the form's save went through. */
  save: () => Promise<boolean>
  saveLast?: boolean
  discard?: () => void
}

type SaveBarContextValue = {
  register: (id: string, state: EntryState, actions: { current: EntryActions }) => void
  unregister: (id: string) => void
  saveAll: () => Promise<void>
}

const SaveBarContext = createContext<SaveBarContextValue | null>(null)

type Phase = "idle" | "saving" | "saved"

const SAVED_FOR = 1600

function sameEntry(a: EntryState | undefined, b: EntryState) {
  return (
    a !== undefined &&
    a.name === b.name &&
    a.dirty === b.dirty &&
    a.changes === b.changes &&
    a.saving === b.saving &&
    a.invalid === b.invalid &&
    a.applies === b.applies &&
    a.verb === b.verb &&
    a.note === b.note &&
    a.form === b.form
  )
}

/** Put the question with the owner of the draft. A page that holds edits across
 * views can outlive the view that draws the bar. Pass section names only. */
export function SettingsExit({ edits, view = false }: { edits: string[]; view?: boolean }) {
  const [leaving, setLeaving] = useState<() => void>()
  const active = edits.length > 0
  useUnloadGuard(active)
  useRouteGuard(
    active,
    (go) => setLeaving(() => go),
    (to) => {
      const here = new URL(window.location.href)
      return (
        to.origin === here.origin &&
        (to.pathname !== here.pathname ||
          (view && to.searchParams.get("tab") !== here.searchParams.get("tab")))
      )
    },
  )
  return (
    <DiscardDialog
      open={leaving !== undefined}
      title="Unsaved changes"
      discard="Discard and go on"
      onStay={() => setLeaving(undefined)}
      onDiscard={() => {
        setLeaving(undefined)
        leaving?.()
      }}
    >
      Leaving discards the unsaved edits to {edits.join(", ")}.
    </DiscardDialog>
  )
}

export function SaveBarProvider({
  children,
  inline,
  guard,
  guardEdits = [],
  showBar = true,
  onReveal,
}: {
  /** Forms that must stay fixed through successive writes can lock their fields for the whole Save. */
  children: React.ReactNode | ((saving: boolean) => React.ReactNode)
  guard?: "page" | "view"
  /** Show a retained settings view before the bar focuses a field in it. */
  onReveal?: () => void
  /** Other edited sections covered by the question. Save and Discard remain their own. */
  guardEdits?: string[]
  /** Keep the leave guard on a retained view while its bar and shortcuts are hidden. */
  showBar?: boolean
  /**
   * The bar holds to the foot of the column it is in rather than floating
   * over the content area: for a settings column that shares the area with
   * something beside it (a section index), where the area's centre is not
   * the column's.
   */
  inline?: boolean
}) {
  const [entries, setEntries] = useState<Record<string, EntryState>>({})
  const actions = useRef(new Map<string, { current: EntryActions }>())
  const latest = useRef(entries)
  const [phase, setPhase] = useState<Phase>("idle")
  const phaseRef = useRef(phase)
  // What the last Save was for, so *Saved* can still say when it applies
  // once the forms it saved have gone clean.
  const [saved, setSaved] = useState<EntryState[]>([])

  useEffect(() => {
    latest.current = entries
    phaseRef.current = phase
  })

  const register = useCallback((id: string, state: EntryState, ref: { current: EntryActions }) => {
    actions.current.set(id, ref)
    const before = latest.current[id]
    // A new edit while the bar still says *Saved* is news the bar has to
    // carry at once, rather than after the confirmation has had its time.
    const edited = before && (state.changes > before.changes || (state.dirty && !before.dirty))
    if (phaseRef.current === "saved" && edited) {
      phaseRef.current = "idle"
      setPhase("idle")
    }
    setEntries((previous) =>
      sameEntry(previous[id], state) ? previous : { ...previous, [id]: state },
    )
  }, [])
  const unregister = useCallback((id: string) => {
    actions.current.delete(id)
    setEntries((previous) => {
      if (!(id in previous)) return previous
      const next = { ...previous }
      delete next[id]
      return next
    })
  }, [])

  const saveAll = useCallback(async () => {
    if (!showBar || phaseRef.current === "saving") return
    const dirty = Object.entries(latest.current).filter(([, entry]) => entry.dirty)
    // One that is saving was sent before this page was opened: the key must wait as the button does.
    const held = Object.values(latest.current).some((entry) => entry.saving)
    if (held || dirty.length === 0 || dirty.some(([, entry]) => entry.invalid)) return
    phaseRef.current = "saving"
    setPhase("saving")
    setSaved(dirty.map(([, entry]) => entry))
    let everyone = true
    // One after another, in page order: two forms on one page write the same
    // configuration, and the second has to be sent after the first's
    // revision came back.
    // A write that changes the page's address would unmount any refused drafts.
    // Hold it until the other forms have all succeeded, regardless of mount order.
    const last: string[] = []
    for (const [id] of dirty) {
      const action = actions.current.get(id)?.current
      if (action?.saveLast) last.push(id)
      else if (!(await action?.save())) everyone = false
    }
    for (const id of last) {
      if (!everyone) break
      everyone = Boolean(await actions.current.get(id)?.current.save())
    }
    setPhase(everyone ? "saved" : "idle")
  }, [showBar])

  useEffect(() => {
    if (phase !== "saved") return
    const timer = window.setTimeout(() => setPhase("idle"), SAVED_FOR)
    return () => window.clearTimeout(timer)
  }, [phase])

  const value = useMemo(() => ({ register, unregister, saveAll }), [register, unregister, saveAll])

  return (
    <SaveBarContext.Provider value={value}>
      {typeof children === "function" ? children(phase === "saving") : children}
      {guard && (
        <SettingsExit
          view={guard === "view"}
          edits={[
            ...Object.values(entries)
              .filter((entry) => entry.dirty)
              .map((entry) => entry.name),
            ...guardEdits,
          ]}
        />
      )}
      {showBar && (
        <SaveBar
          entries={entries}
          phase={phase}
          saved={saved}
          inline={inline}
          onReveal={onReveal}
          onSave={() => void saveAll()}
          onDiscard={() => {
            for (const [id, entry] of Object.entries(entries))
              if (entry.dirty) actions.current.get(id)?.current.discard?.()
          }}
        />
      )}
    </SaveBarContext.Provider>
  )
}

/**
 * Puts a form on the page's bar. Everything but `save` and `discard` is read
 * as it changes; those two are read at the moment they are pressed, so the
 * bar always calls the form's current ones.
 */
export function useSaveBarEntry(
  enabled: boolean,
  state: EntryState,
  entryActions: EntryActions,
): (() => Promise<void>) | undefined {
  const bar = useContext(SaveBarContext)
  const id = useId()
  // The bar and its keyboard shortcut live outside the inert form. Keep the edit counted,
  // but hold the whole Save until the server has answered for this form too.
  const waiting = useWaiting("save")
  const invalid = waiting || state.invalid
  const note = waiting ? "waiting for the server" : state.note
  const ref = useRef(entryActions)
  useEffect(() => {
    // A previous form in the same Save may have taken time to answer.
    ref.current = invalid ? { ...entryActions, save: async () => false } : entryActions
  })
  const { name, dirty, changes, saving, applies, verb, form } = state
  useEffect(() => {
    if (!bar || !enabled) return
    bar.register(id, { name, dirty, changes, saving, invalid, applies, verb, note, form }, ref)
  }, [bar, enabled, id, name, dirty, changes, saving, invalid, applies, verb, note, form])
  useEffect(() => {
    if (!bar || !enabled) return
    return () => bar.unregister(id)
  }, [bar, enabled, id])
  return bar?.saveAll
}

function SaveBar({
  entries,
  phase,
  saved,
  inline,
  onReveal,
  onSave,
  onDiscard,
}: {
  entries: Record<string, EntryState>
  phase: Phase
  saved: EntryState[]
  inline?: boolean
  onReveal?: () => void
  onSave: () => void
  onDiscard: () => void
}) {
  const all = Object.values(entries)
  const dirty = all.filter((entry) => entry.dirty)
  const wrong = dirty.find((entry) => entry.invalid)
  const field = useFaultName(wrong?.form)
  // A URL-backed view may still be hidden on the next animation frame.
  // Follow its render and only focus the form the reader asked for.
  const pendingFault = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const form = pendingFault.current
    if (!form) return
    if (form === wrong?.form && form.closest("[hidden], [inert]")) return
    pendingFault.current = null
    if (form === wrong?.form) showFault(form)
  })
  const fix = () => {
    const form = wrong?.form
    if (!form) return
    if (onReveal && form.closest("[hidden], [inert]")) {
      pendingFault.current = form
      onReveal()
    } else showFault(form)
  }
  const saving = phase === "saving" || all.some((entry) => entry.saving)
  const visible = dirty.length > 0 || phase !== "idle"
  // A review can open after Save has become disabled and lost focus. Keep
  // its place until the review closes and the same draft is editable again.
  useFocusTrail()

  useEffect(() => {
    if (dirty.length === 0) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        if (event.defaultPrevented || keyOwnedElsewhere()) return
        event.preventDefault()
        onSave()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [dirty.length, onSave])

  if (!visible) return null

  // Every write went through. A form can look dirty for a moment longer —
  // until its saved value is read back — and that is not an edit left over.
  const done = phase === "saved"
  const shown = done || dirty.length === 0 ? saved : dirty
  const changes = shown.reduce((sum, entry) => sum + Math.max(entry.changes, 1), 0)
  // A form that says these itself is the only one on its page that does.
  const verb = shown.find((entry) => entry.verb)?.verb ?? "Save"
  const note = shown.find((entry) => entry.note)?.note
  const line = done
    ? (note ?? appliesLine(shown.map((entry) => entry.applies)))
    : pendingLine(shown, wrong && (field || wrong.name))

  return (
    <FloatingBar
      position={inline ? "sticky" : "viewport"}
      state={done ? "saved" : saving ? "saving" : "dirty"}
      headline={
        done
          ? "Saved"
          : saving
            ? changes === 1
              ? "Saving 1 change…"
              : `Saving ${changes} changes…`
            : changes === 1
              ? "1 unsaved change"
              : `${changes} unsaved changes`
      }
      note={
        !done && !note && wrong?.form ? (
          <button
            type="button"
            onClick={fix}
            // Its press box grows up over the headline, which is only words:
            // centred on a line this small it would lie over Discard and Save
            // where the bar wraps.
            className={cn(
              INLINE_LINK,
              "relative text-left wrap-anywhere text-foreground after:absolute after:inset-x-0 after:-bottom-1 after:h-6 pointer-coarse:after:h-[44px]",
            )}
          >
            {line}
          </button>
        ) : (
          line
        )
      }
      // The name of a field cut at the bar's edge would not say which it is.
      noteWraps={Boolean(wrong?.form)}
      actions={
        !done && (
          <>
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onDiscard}>
              Discard
            </Button>
            <Button
              type="button"
              size="sm"
              pending={saving}
              disabled={wrong !== undefined}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true })
                onSave()
              }}
              aria-keyshortcuts="Control+S Meta+S"
            >
              {verb}
              <SaveKey hidden={saving} />
            </Button>
          </>
        )
      }
    />
  )
}
