"use client"

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { answers } from "@/lib/answers"
import { get, put } from "@/lib/api"
import { isTransient } from "@/lib/backoff"
import { afterSave, moved, stillOpen, type Draft } from "@/lib/edits"
import {
  forgetSessionState,
  useMemoryState,
  useSessionState,
  workingSession,
  workingState,
} from "@/lib/view-state"
import { markOf, noteMark } from "@/hooks/poll-reading"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentConfiguration, DeploymentEnvironmentConfiguration } from "@/lib/types"
import { ErrorState } from "@/components/state"
import { useDraftScope } from "@/components/deploy/project-context"
import { SettingsSkeleton } from "@/components/deploy/settings/settings-skeleton"

type Owned = Pick<
  DeploymentConfiguration,
  "build" | "runtime" | "dependencies" | "checks" | "domains"
>

/** A part a form owns: its value, or how to make it from the latest copy. */
type ConfigurationChanges = {
  [K in keyof Owned]?: Owned[K] | ((latest: DeploymentEnvironmentConfiguration) => Owned[K])
}

/**
 * The environment's desired configuration, and the one way to change it.
 *
 * Every settings section reads the same document and writes it back with
 * the revision it read, so a save made from a stale tab is refused rather
 * than silently overwriting somebody else's. `save` takes only the parts a
 * form owns and fills the rest from the latest copy, and resolves to the
 * configuration as the server wrote it.
 *
 * A write answers with the whole configuration, and that answer is the
 * latest copy until one of a higher revision is read. The page's
 * save bar writes its dirty forms one after another, and the second used to
 * go out with the revision the first had just replaced — refused — and with
 * the first form's part as it was before, which would have undone it. A form
 * that owns only some of a part (Build's release tasks are a field of
 * `build`) passes a function and changes just that. The copy is kept in
 * memory and not on the page: one that is opened while a save is on its way
 * may be answered with what was there before it, and is asked nothing more.
 *
 * `adopt` is for a write at another address that answers with it too.
 */
export function useConfiguration(projectId: number, environmentId: number) {
  const state = usePoll(
    (signal) =>
      get<DeploymentEnvironmentConfiguration>(
        `/deploy/${projectId}/environments/${environmentId}/configuration`,
        undefined,
        signal,
      ),
    0,
    [projectId, environmentId],
    { enabled: projectId > 0 && environmentId > 0 },
  )
  const { data: read, refresh } = state
  const key = `deploy.${projectId}.${environmentId}.configuration`
  const [written] = useMemoryState<DeploymentEnvironmentConfiguration | null>(key, null)
  const current = read && newer(read, written)

  const adopt = useCallback(
    async <T extends DeploymentEnvironmentConfiguration>(write: Promise<T>) => {
      const session = workingSession()
      try {
        const now = await write
        if (workingSession() === session) {
          noteMark(now, answers.mark())
          workingState.memory.write(key, now)
        }
        return now
      } finally {
        // After a refusal too: one for its revision is refused again for as long as that is not read.
        refresh()
      }
    },
    [key, refresh],
  )
  const save = useCallback(
    async (changes: ConfigurationChanges) => {
      if (!read) throw new Error("The configuration has not loaded yet")
      // Looked up now: the form beside this one may have been saved since this was drawn.
      const latest = newer(read, workingState.memory.read(key) as typeof written)
      const part = <K extends keyof Owned>(key: K): Owned[K] => {
        const change = changes[key] as
          Owned[K] | ((latest: DeploymentEnvironmentConfiguration) => Owned[K]) | undefined
        if (change === undefined) return latest[key]
        return typeof change === "function" ? change(latest) : change
      }
      return adopt(
        put<DeploymentEnvironmentConfiguration>(
          `/deploy/${projectId}/environments/${environmentId}/configuration`,
          {
            revision: latest.revision,
            build: part("build"),
            runtime: part("runtime"),
            dependencies: part("dependencies"),
            checks: part("checks"),
            domains: part("domains"),
          },
        ),
      )
    },
    [read, key, projectId, environmentId, adopt],
  )
  return {
    configuration: current,
    loading: state.loading && !current,
    /** The poll, for `Answered`: whether what the forms are filled from is only remembered. */
    read: state,
    error: state.error,
    refresh,
    save,
    adopt,
  }
}

/** Each write makes a revision one higher than the last. What is remembered may be the older one. */
const newer = <T extends { revision: number }>(read: T, written: T | null | undefined): T =>
  written && written.revision > read.revision ? written : read

/**
 * The three states a settings section passes through before it has a form
 * to show. Rendered by the section, so its head stays put while it loads.
 */
export function ConfigurationState({
  state,
  children,
}: {
  state: ReturnType<typeof useConfiguration>
  children: (configuration: DeploymentEnvironmentConfiguration) => React.ReactNode
}) {
  if (state.loading) return <SettingsSkeleton />
  if (state.error && !state.configuration)
    return <ErrorState what="these settings" error={state.error} onRetry={state.refresh} />
  if (!state.configuration) return null
  return <>{children(state.configuration)}</>
}

/**
 * Whether a field is one the server leaves out. The plan is decoded into Go
 * structs with no pointer fields, so a missing field *is* its zero value, and
 * the `omitempty` ones are written back missing: a switch turned on and off
 * again, or a path typed and cleared, is what was saved, not an edit. Read as
 * one, it put "Unsaved changes" and a brand Save on a form nobody could make
 * clean — saving it changed nothing the server returned, so not even a save
 * cleared it.
 */
function omitted(value: unknown) {
  return (
    value === undefined ||
    value === null ||
    value === false ||
    value === 0 ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  )
}

/** A field as the server would write it back: absent when it is empty. */
function asSaved(value: unknown) {
  return omitted(value) ? undefined : value
}

/**
 * A value as one string whatever order its keys were written in, so two
 * reads of the same saved plan compare equal. A missing key, one set to
 * `undefined` — as it is once the draft has been through session storage —
 * and one holding an empty value are the same thing here (`omitted`). Only an
 * object's fields are dropped: a list keeps every position it has.
 */
function canonical(value: unknown): string {
  return (
    JSON.stringify(value, (_, inner: unknown) =>
      isRecord(inner)
        ? Object.fromEntries(
            Object.entries(inner)
              .filter(([, field]) => !omitted(field))
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          )
        : inner,
    ) ?? ""
  )
}

/**
 * How many edits a draft holds against what is saved: one per field of an
 * object that differs, one per position of a list — an edited health check
 * and an added one are two — and one for anything else that differs.
 */
export function draftChanges(value: unknown, saved: unknown): number {
  if (Array.isArray(value) && Array.isArray(saved)) {
    const length = Math.max(value.length, saved.length)
    let count = 0
    for (let i = 0; i < length; i++) if (canonical(value[i]) !== canonical(saved[i])) count++
    return count
  }
  if (isRecord(value) && isRecord(saved)) {
    const keys = new Set([...Object.keys(value), ...Object.keys(saved)])
    return [...keys].filter(
      (key) => canonical(asSaved(value[key])) !== canonical(asSaved(saved[key])),
    ).length
  }
  return canonical(value) === canonical(saved) ? 0 : 1
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/**
 * A settings section's unsaved edits, kept for the tab with what the
 * section said when they were typed.
 *
 * The drafts used to be keyed on the configuration's revision, which every
 * save on the page bumps — so saving Health checks restarted the Runtime
 * form beside it from the server's copy, and an operator's unsaved port and
 * memory limit were gone without a word. Held with *this* section's saved
 * value instead, a sibling's save leaves the draft alone, which is the
 * independence each form already claimed to have. Where that value moves
 * because somebody else changed the same thing, the draft moves with it, also
 * on a page that was left meanwhile: what was typed is over the new value,
 * and the rest of it is new (`carried`).
 *
 * Its own save goes through `send`, which takes the write and what the write
 * is answered with, in the draft's own shape: the server sorts a list, trims
 * a line and writes `5.50` as `5.5`. From the press to that answer the draft
 * stands on what was saved when it was pressed, whatever is read meanwhile:
 * a read may have left before the write or after it, and says nothing of
 * which. With the answer it stands on that, and what was typed since is over
 * it, still to be saved. It stands on it until a read that was asked for
 * after it has come, whatever that says and however long it takes. A form
 * that saves in more than one write calls `landed` after each but the last,
 * with what is saved by then and with what went out so far: a refusal of the
 * next leaves what was typed for it. It says that it writes `inParts`: what
 * none of them wrote is not answered by the rest, if that went out before.
 * `saving` is true all that while, also on a page that is opened meanwhile,
 * and holds the bar's Save and Discard: what is on its way can neither be
 * taken back nor be overtaken.
 *
 * What went out is noted with the draft until it is answered or refused. Where
 * the line drops in between, or the tab is loaded anew, nobody knows whether
 * it was saved until the next read says so: every form reads again however its
 * save ended. Two that share a key have to be filled from the same read, and
 * one that is filled from two hands over the older of them (`earliest`).
 *
 * `key` names the section (`deploy.7.settings.build`), `read` is what it says
 * by the last read, and `from` is that read's answer itself, as the poll
 * handed it out: when it was asked for is noted of it (`markOf`). `saved` is
 * what the edits are counted against, which is newer than `read` until the
 * read after a save is there. `changed` answers for a group of fields, so a
 * section's head can say which part of a long form has the edits; `changes`
 * is the count the foot prints; `discard` drops the draft and the form reads
 * the saved value again.
 */
export function useSettingDraft<T>(key: string, read: T, from: object | undefined) {
  // Staging can be removed and created again. The draft and any save still
  // outstanding belong to the environment id, even when the name is reused.
  const scope = useDraftScope()
  const section = `${key}${scope}`
  // In memory and not in the form: a save goes on where the page is left, and the page may be
  // open again when it is answered.
  const [out] = useMemoryState<Out<T> | null>(`${section}.out`, null)
  const [last, setAnswer] = useMemoryState<Answer<T> | null>(`${section}.answer`, null)
  const answer = last && markOf(from) < last.mark ? last : null
  const saved = useSettled(out ? out.saved : answer ? answer.now : read)
  const stored = `${section}@draft`
  const [held, setHeld] = useSessionState<Draft<T> | null>(stored, null)
  // The versions before this one named a draft after what was saved, and nothing reads that any
  // longer. A tab left open across the upgrade would hold it until it is closed, and one from
  // longer ago may have a password in it.
  useEffect(() => {
    forgetSessionState(`${section}@`, stored)
    if (scope) {
      // Older drafts without an environment id cannot be safely reassigned.
      forgetSessionState(`${key}@`)
      forgetSessionState(`${key}.staging@`)
    }
  }, [key, scope, section, stored])
  // Whether this stands on what was asked for after the last save nobody heard of. What was read
  // before that cannot say whether it was stored, nor can the answer to another.
  const unheard = workingState.memory.read(`${section}.unheard`) as number | undefined
  const heard = !out && !answer && markOf(from) >= (unheard ?? 0)
  const draft = useMemo(() => held && moved(held, saved, heard, savedAs), [held, saved, heard])
  const value = draft ? draft.value : saved

  const latest = useRef({ saved, heard })
  useLayoutEffect(() => {
    latest.current = { saved, heard }
    // Not while a save is out: what it has written so far is put together in there.
    if (out) return
    if (last && !answer) setAnswer(null)
    // Once the saved value has moved on, so does the draft. Left where it was it would resurface
    // should the saved value ever come back round to what it was — a saved draft reappearing as
    // unsaved edits the next time the setting is changed back. What is only remembered is no
    // ground for that: the draft may have been typed over something newer.
    if (!held || !draft || !(answer || markOf(from) >= 0)) return
    // A save nobody heard of was not stored where a read that was asked for after it says what was
    // there before. Noted any longer, a switch that was put back since would be an edit of what
    // somebody else sets it to one day.
    const not = draft === held && held.sent?.length && heard
    if (draft === held && !not) return
    if (draft.sent?.length && !not) setHeld(draft)
    else if (draftChanges(draft.value, saved) > 0) setHeld({ on: draft.on, value: draft.value })
    else forgetSessionState(stored)
  })
  const set = useCallback(
    (next: T | ((prev: T) => T)) =>
      setHeld((now) => {
        const was = movedOr(now, latest.current.saved, latest.current.heard)
        const typed = typeof next === "function" ? (next as (prev: T) => T)(was.value) : next
        return { ...was, value: typed }
      }),
    [setHeld],
  )

  const changes = draftChanges(value, saved)
  const changed = (fields: (keyof T)[]) =>
    fields.some((field) => !sameSaved((value as Fields<T>)[field], (saved as Fields<T>)[field]))
  const discard = () => forgetSessionState(stored)

  const send = async (
    write: (landed: Landed<T>) => Promise<T>,
    { inParts = false }: { inParts?: boolean } = {},
  ) => {
    const { session, memory } = workingState
    // Signed out since: the draft is gone, and the next to sign in is told nothing of this.
    const signedIn = workingSession()
    const gone = () => workingSession() !== signedIn
    const waiting = () => memory.read(`${section}.out`) as Out<T> | undefined
    const typed = () => session.read(stored) as Draft<T> | undefined

    const pressed = movedOr(typed(), saved, heard)
    /** What went out before this and was never answered. The server has one of those, or none. */
    let open = pressed.sent ?? []
    /** What of this is still to be answered, in the words of what is saved by now. */
    let left = value
    let before: { went: T; now: T } | undefined
    const land = (now: T, went: T, more: boolean) => {
      if (gone()) return
      const draft = typed()
      // What it says otherwise than what went out was typed since.
      const next = draft && afterSave(draft.value, went, now, savedAs)
      left = afterSave(left, went, now, savedAs)
      open = inParts ? stillOpen(open, saved, now, savedAs) : []
      const noted = more ? [...open, left] : open
      // With anything still to be answered it is written down even where it only says what is
      // saved: that a field was put back is to be seen nowhere else.
      if (next !== undefined && (noted.length > 0 || draftChanges(next, now) > 0))
        session.write(stored, { on: now, value: next, ...(noted.length > 0 && { sent: noted }) })
      else session.forget(stored)
      memory.write(`${section}.answer`, { now, mark: answers.mark() })
      const still = waiting()
      if (still) memory.write(`${section}.out`, { ...still, saved: now })
    }
    memory.write(`${section}.out`, { saved, by: write })
    const other = open.filter((one) => !sameSaved(one, value))
    session.write(stored, { ...pressed, sent: [...other, value] })
    try {
      const answered = await write((now, went) => {
        const part = before ? afterSave(went, before.went, before.now, savedAs) : went
        before = { went, now }
        land(now, part, true)
      })
      land(answered, left, false)
    } catch (error) {
      const draft = typed()
      if (draft && !gone()) {
        // Refused, so that nothing of it was saved. After anything else it may have been.
        if (!isTransient(error))
          session.write(stored, { on: draft.on, value: draft.value, sent: open })
        else memory.write(`${section}.unheard`, answers.mark())
      }
      throw error
    } finally {
      if (waiting()?.by === write) memory.forget(`${section}.out`)
    }
  }
  const saving = out !== null
  return { value, saved, set, dirty: changes > 0, changes, changed, discard, send, saving }
}

const movedOr = <T,>(draft: Draft<T> | null | undefined, saved: T, heard: boolean): Draft<T> =>
  draft ? moved(draft, saved, heard, savedAs) : { on: saved, value: saved }

/** The same object for as long as it says the same: most are put together anew by each draw. */
function useSettled<T>(value: T): T {
  const [held, setHeld] = useState({ value })
  if (sameSaved(held.value, value)) return held.value
  setHeld({ value })
  return value
}

type Fields<T> = Record<keyof T, unknown>

/** What a form hands over once a write went through: what is saved now, and what went out of it. */
type Landed<T> = (now: T, went: T) => void

/** While a save is on its way: what the draft stands on until it is answered, and whose it is. */
type Out<T> = { saved: T; by: unknown }

/** What a save was answered with, and how much this tab had changed by then. */
type Answer<T> = { now: T; mark: number }

/** What a value says once it is saved. */
const savedAs = (value: unknown) => canonical(asSaved(value))
const sameSaved = (a: unknown, b: unknown) => savedAs(a) === savedAs(b)
