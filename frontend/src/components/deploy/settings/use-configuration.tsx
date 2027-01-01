"use client"

import { useCallback, useLayoutEffect, useRef } from "react"
import { answers } from "@/lib/answers"
import { get, put } from "@/lib/api"
import { afterSave } from "@/lib/edits"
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
 * A short fingerprint of a saved value: djb2 over its canonical form, as
 * eight hex digits so no digest is a prefix of another.
 */
export function settingDigest(value: unknown): string {
  const text = canonical(value)
  let hash = 5381
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0
  return hash.toString(16).padStart(8, "0")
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
 * A settings section's unsaved edits, kept for the tab and tied to the
 * section's own saved value.
 *
 * The drafts used to be keyed on the configuration's revision, which every
 * save on the page bumps — so saving Health checks restarted the Runtime
 * form beside it from the server's copy, and an operator's unsaved port and
 * memory limit were gone without a word. Keyed on a digest of *this*
 * section's saved value instead, a sibling's save leaves the draft alone,
 * which is the independence each form already claimed to have. Where that
 * value moves because somebody else changed the same thing, the draft moves
 * with it: what was typed is over the new value, and the rest of it is new.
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
 * next leaves what was typed for it. `saving` is true all that while, also on
 * a page that is opened meanwhile, and holds the bar's Save and Discard: what
 * is on its way can neither be taken back nor be overtaken.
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
  // Staging starts as a copy of production, so the two hold equal saved
  // values often enough that the digest alone would hand one's draft to
  // the other.
  const section = `${key}${useDraftScope()}`
  // In memory and not in the form: a save goes on where the page is left, and the page may be
  // open again when it is answered.
  const [out] = useMemoryState<Out<T> | null>(`${section}.out`, null)
  const [last, setAnswer] = useMemoryState<Answer<T> | null>(`${section}.answer`, null)
  const answer = last && markOf(from) < last.mark ? last : null
  const saved = out ? out.saved : answer ? answer.now : read
  const stored = `${section}@${settingDigest(saved)}`
  const [value, set] = useSessionState<T>(stored, saved)
  // Not while a save is out: what it has written so far is put together in there.
  useLayoutEffect(() => {
    if (last && !answer && !out) setAnswer(null)
  })

  // Once the saved value has moved on, the draft typed against the old one goes with it. Left where
  // it was it would resurface should the saved value ever come back round to what it was — a saved
  // draft reappearing as unsaved edits the next time the setting is changed back. Before the next
  // key is pressed, or that key would be typed into the old one.
  const before = useRef({ section, stored, saved })
  useLayoutEffect(() => {
    const was = before.current
    before.current = { section, stored, saved }
    if (was.stored === stored) return
    const { session } = workingState
    const draft = session.read(was.stored) as T | undefined
    forgetSessionState(was.stored)
    if (draft === undefined || was.section !== section || session.read(stored) !== undefined) return
    const next = afterSave(draft, was.saved, saved)
    if (draftChanges(next, saved) > 0) session.write(stored, next)
  })

  const changes = draftChanges(value, saved)
  const changed = (fields: (keyof T)[]) =>
    fields.some((field) => !sameSaved((value as Fields<T>)[field], (saved as Fields<T>)[field]))
  const discard = () => forgetSessionState(stored)

  const send = async (write: (landed: Landed<T>) => Promise<T>) => {
    const { session, memory } = workingState
    const signedIn = workingSession()
    const waiting = () => memory.read(`${section}.out`) as Out<T> | undefined
    // `went` is saved, as `now`. What the draft says otherwise by now was typed since.
    const land = (now: T, went: T, more: boolean) => {
      // Signed out since: the draft is gone, and the next to sign in is told nothing of this.
      if (workingSession() !== signedIn) return
      const still = waiting()
      const stands = still ? still.saved : saved
      const before = `${section}@${settingDigest(stands)}`
      // No draft there is one that only said what was saved, and nothing was typed since.
      const next = afterSave((session.read(before) as T | undefined) ?? went, went, now)
      session.forget(before)
      // With another write to come it is written down even where it only says what is saved: that a
      // field was put back is to be seen nowhere else.
      if (more || draftChanges(next, now) > 0)
        session.write(`${section}@${settingDigest(now)}`, next)
      memory.write(`${section}.answer`, { now, mark: answers.mark() })
      if (still) memory.write(`${section}.out`, { ...still, saved: now })
    }
    memory.write(`${section}.out`, { saved, by: write })
    try {
      land(await write((now, went) => land(now, went, true)), value, false)
    } finally {
      if (waiting()?.by === write) memory.forget(`${section}.out`)
    }
  }
  const saving = out !== null
  return { value, saved, set, dirty: changes > 0, changes, changed, discard, send, saving }
}

type Fields<T> = Record<keyof T, unknown>

/** What a form hands over once a write went through: what is saved now, and what went out of it. */
type Landed<T> = (now: T, went: T) => void

/** While a save is on its way: what the draft stands on until it is answered, and whose it is. */
type Out<T> = { saved: T; by: unknown }

/** What a save was answered with, and how much this tab had changed by then. */
type Answer<T> = { now: T; mark: number }

const sameSaved = (a: unknown, b: unknown) => canonical(asSaved(a)) === canonical(asSaved(b))
