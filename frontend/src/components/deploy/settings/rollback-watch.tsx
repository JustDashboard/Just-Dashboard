"use client"

import { useEffect, useState } from "react"
import { ApiError, get, put } from "@/lib/api"
import { Answered } from "@/components/answered"
import { notify } from "@/lib/toast"
import { earliest, markOf } from "@/hooks/poll-reading"
import { useAuth, useReadSession } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type { RollbackPolicy, RollbackWatchResponse } from "@/lib/types"
import { Field, FieldRow, FormNote, OptionList, OptionRow } from "@/components/form"
import { FactsLine } from "@/components/settings/facts-line"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import {
  DEFAULT_ROLLBACK_POLICY,
  policyLine,
  skewLine,
} from "@/components/deploy/rollback-watch-model"
import { draftChanges, useSettingDraft } from "@/components/deploy/settings/use-configuration"
import { freshPolicy } from "@/components/deploy/settings/fresh-policy"
import {
  SettingForm,
  SettingSection,
  settingStatus,
  SettingUnread,
} from "@/components/settings/setting-card"

/** The form's own shape: numbers as typed, so a field can be emptied. */
type PolicyDraft = {
  keepWarm: boolean
  automatic: boolean
  windowMinutes: string
  /** Keep the exact saved value when comparing the rounded field with the server. */
  windowSeconds: number
  errorRateMargin: string
  latencyFactor: string
  minRequests: string
  /** The plan's `runtime.skewProtection`, saved with the plan. */
  skewProtection: boolean
}

/** A missing term must never populate the form from the defaults used to size its skeleton. */
function checkedReading(reading: RollbackWatchResponse) {
  const policy = reading?.policy
  if (
    !policy ||
    typeof policy.keepWarm !== "boolean" ||
    typeof policy.automatic !== "boolean" ||
    !Number.isSafeInteger(policy.windowSeconds) ||
    !Number.isFinite(policy.errorRateMargin) ||
    !Number.isFinite(policy.latencyFactor) ||
    !Number.isSafeInteger(policy.minRequests)
  )
    throw new Error("The server did not return all the rollback terms.")
  return reading
}

function draftOf(policy: RollbackPolicy, skewProtection: boolean): PolicyDraft {
  return {
    skewProtection,
    keepWarm: policy.keepWarm,
    automatic: policy.automatic,
    windowMinutes: String(Math.max(1, Math.round(policy.windowSeconds / 60))),
    windowSeconds: policy.windowSeconds,
    errorRateMargin: String(policy.errorRateMargin),
    latencyFactor: String(policy.latencyFactor),
    minRequests: String(policy.minRequests),
  }
}

/** What is outside the bounds the server holds the terms to (`validateRollbackPolicy`). */
function problemsOf(draft: PolicyDraft) {
  const minutes = Number(draft.windowMinutes)
  const margin = Number(draft.errorRateMargin)
  const factor = Number(draft.latencyFactor)
  const requests = Number(draft.minRequests)
  return {
    windowMinutes:
      !Number.isInteger(minutes) || minutes < 1 || minutes > 60
        ? "The window is between 1 and 60 minutes."
        : undefined,
    errorRateMargin:
      margin >= 0.5 && margin <= 50 ? undefined : "The 5xx margin is between 0.5 and 50 points.",
    latencyFactor:
      factor >= 1.2 && factor <= 10 ? undefined : "The slowdown factor is between 1.2 and 10.",
    minRequests:
      !Number.isInteger(requests) || requests < 5 || requests > 100000
        ? "At least 5 requests decide."
        : undefined,
  }
}

function policyOf(draft: PolicyDraft, saved: PolicyDraft): RollbackPolicy | string {
  const problem = Object.values(problemsOf(draft)).find(Boolean)
  if (problem) return problem
  return {
    keepWarm: draft.keepWarm,
    automatic: draft.keepWarm && draft.automatic,
    windowSeconds:
      draft.windowMinutes === saved.windowMinutes
        ? saved.windowSeconds
        : Number(draft.windowMinutes) * 60,
    errorRateMargin: Number(draft.errorRateMargin),
    latencyFactor: Number(draft.latencyFactor),
    minRequests: Number(draft.minRequests),
  }
}

/**
 * The terms in the few words a section's head holds. The model's own sentence
 * (`policyLine`) is the full account, two lines of it, and is what the mark
 * beside this line opens.
 */
function factsLine(policy: RollbackPolicy, skew: boolean) {
  if (!policy.keepWarm)
    return skew
      ? "Previous release removed once a new one is live · visitors keep it while it drains"
      : "Previous release removed once a new one is live"
  const minutes = Math.round(policy.windowSeconds / 60)
  const window =
    policy.windowSeconds % 60 === 0
      ? `${minutes} ${minutes === 1 ? "minute" : "minutes"}`
      : `${policy.windowSeconds} seconds`
  return [
    `Previous release kept warm for ${window}`,
    policy.automatic
      ? `rolls back at +${policy.errorRateMargin} points of 5xx or ${policy.latencyFactor}× slower`
      : "switch back by hand",
    skew && "visitors keep their release",
  ]
    .filter(Boolean)
    .join(" · ")
}

/**
 * What happens to the release a blue/green cutover replaces: kept warm —
 * paused, holding its memory and nothing else — for a window in which the
 * new release is read against it, and switched back to automatically when
 * the new one fails where the old one did not. The section is its own form on
 * the page's save bar, since the terms are saved apart from the plan; they
 * apply from the next cutover, so a window already open keeps the terms it
 * opened with.
 *
 * Skew protection is the plan's (`runtime.skewProtection`) but is set here,
 * beside the warm window it lives in: it keeps the warm release running for
 * the visitors it answered first, for as long as the window lasts. It goes
 * out as the plan's own save, changing that one field of the latest copy.
 */
export function RollbackWatchForm({
  projectId,
  environmentId,
  blueGreen,
  skew,
}: {
  projectId: number
  environmentId: number
  /** Whether the saved plan releases blue/green, the only kind kept warm. */
  blueGreen: boolean
  skew: {
    /** The saved plan's switch. */
    saved: boolean
    /** The plan it is from. */
    from: object
    /** Why the plan cannot have it, when it cannot. */
    refusal?: string
    save: (on: boolean) => Promise<unknown>
    refresh: () => void
  }
}) {
  const { can } = useAuth()
  const session = useReadSession()
  const canEdit = can("system.admin")
  const base = `/deploy/${projectId}/environments/${environmentId}`
  const read = usePoll(
    (signal) =>
      get<RollbackWatchResponse>(`${base}/rollback-watch`, undefined, signal).then(checkedReading),
    60000,
    [base],
  )
  const saved = read.data?.policy ?? DEFAULT_ROLLBACK_POLICY
  const draft = useSettingDraft<PolicyDraft>(
    `deploy.${projectId}.settings.rollback`,
    draftOf(saved, skew.saved),
    earliest(read.data, skew.from),
  )
  // The plan is read once and not in rounds, so it is read again with the terms where it is older
  // than they are. Left at that, as after one read that failed, the form would stand on the answer
  // to its last save for good, and somebody else's change to the terms would not be seen.
  const planMark = markOf(skew.from)
  const behind = planMark >= 0 && markOf(read.data) > planMark
  const { refresh: readPlan } = skew
  useEffect(() => {
    if (behind) readPlan()
  }, [behind, read.lastSuccess, readPlan])
  const value = draft.value
  const patch = (next: Partial<PolicyDraft>) => draft.set({ ...value, ...next })
  const [error, setError] = useState<string>()
  const parsed = policyOf(value, draft.saved)
  const problems = problemsOf(value)
  const invalid = typeof parsed === "string"
  // A value out of bounds is said under its field, and the head keeps the
  // terms in force. Under a switch that is off the field is folded away, so
  // the head says it instead.
  const shown = value.keepWarm && (value.automatic || Boolean(problems.windowMinutes))
  const said = typeof parsed === "string" && shown ? saved : parsed

  if (read.data?.preview) return null

  const save = async () => {
    if (typeof parsed === "string") {
      setError(parsed)
      return false
    }
    setError(undefined)
    try {
      await draft.send(
        async (landed) => {
          session.throwIfAborted()
          const { skewProtection } = value
          let now = draft.saved
          if (skewProtection !== now.skewProtection) {
            await skew.save(skewProtection)
            // Saved by itself: the terms below may still be refused, and what was typed for them stays.
            now = { ...now, skewProtection }
            landed(now, now)
          }
          if (draftChanges(value, now) > 0) {
            const path = `${base}/rollback-policy`
            await freshPolicy<RollbackWatchResponse>(
              `${base}/rollback-watch`,
              now,
              (answer) =>
                answer.preview ? undefined : draftOf(checkedReading(answer).policy, skewProtection),
              { writePath: path, session },
            )
            now = draftOf(
              await put<RollbackPolicy>(path, parsed, { signal: session }),
              skewProtection,
            )
          }
          return now
        },
        { inParts: true },
      )
      return true
    } catch (failure) {
      // A plan refusal names the switch, and is the form's sentence.
      if (failure instanceof ApiError && failure.field === "runtime.skewProtection") {
        setError(failure.message)
        return false
      }
      notify.error("Could not save the rollback terms", failure)
      setError(failure instanceof Error ? failure.message : String(failure))
      return false
    } finally {
      // Refused as well: the switch may have been saved before the terms were.
      read.refresh()
    }
  }

  const number = (
    id: string,
    field: keyof PolicyDraft,
    unit: string,
    props: React.ComponentProps<typeof InputGroupInput>,
  ) => (
    <InputGroup>
      <InputGroupInput
        id={id}
        type="number"
        value={String(value[field])}
        readOnly={!canEdit}
        className="font-id"
        onChange={(event) => patch({ [field]: event.target.value })}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>{unit}</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  )

  const state = (
    <FactsLine
      line={typeof said === "string" ? said : factsLine(said, value.skewProtection)}
      about="What happens after a release goes live"
    >
      {typeof said === "string" ? said : policyLine(said)}
      {typeof said !== "string" && skewLine(value.skewProtection, said) && (
        <> {skewLine(value.skewProtection, said)}</>
      )}{" "}
      With skew protection, each visitor&apos;s first answer sets a jd_release cookie naming the
      release that gave it, and the previous release keeps answering the visitors whose cookie names
      it — pages, scripts and styles alike — so a page loaded before the cutover never asks the new
      release for files it does not have.
    </FactsLine>
  )
  const fields = (
    <>
      <OptionList>
        <OptionRow
          title="Keep the previous release warm"
          hint="Paused, not removed, so traffic can switch back in a moment"
          checked={value.keepWarm}
          onCheckedChange={(keepWarm) => patch({ keepWarm })}
          disabled={!canEdit}
        >
          <FieldRow>
            <Field
              label="Window"
              htmlFor="rollback-window"
              info="How long the previous release is held, with its memory and doing no work. A new deployment, or less than a tenth of the server's memory left, removes it early."
              error={problems.windowMinutes}
            >
              {number("rollback-window", "windowMinutes", "minutes", { min: 1, max: 60 })}
            </Field>
          </FieldRow>
        </OptionRow>
        <OptionRow
          title="Roll back automatically"
          hint="Traffic goes back when the new release fails or slows past these lines"
          checked={value.keepWarm && value.automatic}
          onCheckedChange={(automatic) => patch({ automatic })}
          disabled={!canEdit || !value.keepWarm}
        >
          <div className="space-y-4">
            <FieldRow>
              <Field
                label="5xx share above the previous release"
                htmlFor="rollback-margin"
                info="During the window the new release's requests are read against the previous release's own, and a rollback tells every channel that hears about failures. In percentage points: with 5, a release whose 5xx share is more than five points above the previous release's is rolled back. A previous release that served too little to trust is taken as clean."
                error={problems.errorRateMargin}
              >
                {number("rollback-margin", "errorRateMargin", "points", {
                  min: 0.5,
                  max: 50,
                  step: 0.5,
                })}
              </Field>
              <Field
                label="Slowdown against the previous release"
                htmlFor="rollback-factor"
                info="A multiple of the time 19 in 20 of the previous release's requests finished inside, and always at least a quarter of a second slower, so 4 ms becoming 9 ms is not a regression. An nginx ingress records no durations, so there only the 5xx share decides."
                error={problems.latencyFactor}
              >
                {number("rollback-factor", "latencyFactor", "×", {
                  min: 1.2,
                  max: 10,
                  step: 0.1,
                })}
              </Field>
            </FieldRow>
            <FieldRow>
              <Field
                label="Requests before deciding"
                htmlFor="rollback-requests"
                info="Nothing is decided over fewer requests than this, so three unlucky ones cannot roll a release back."
                error={problems.minRequests}
              >
                {number("rollback-requests", "minRequests", "requests", {
                  min: 5,
                  max: 100000,
                })}
              </Field>
            </FieldRow>
          </div>
        </OptionRow>
        <OptionRow
          title="Keep each visitor on the release that answered them"
          hint="Skew protection: a page loaded before a cutover keeps its release"
          checked={value.skewProtection}
          onCheckedChange={(skewProtection) => patch({ skewProtection })}
          disabled={!canEdit || (Boolean(skew.refusal) && !value.skewProtection)}
        />
      </OptionList>
      {skew.refusal && value.skewProtection && (
        <FormNote tone="warning" className="animate-rise">
          Skew protection will be refused on the next save: {skew.refusal}.
        </FormNote>
      )}
      {value.skewProtection && !skew.refusal && !value.keepWarm && (
        <FormNote className="animate-rise">
          With the previous release not kept warm, its visitors stay on it only while it drains,
          then move to the new release.
        </FormNote>
      )}
      {!blueGreen && value.keepWarm && (
        <FormNote className="animate-rise">
          Only a blue / green release is kept warm. This environment releases stop first, so the
          previous release is stopped before the new one starts and there is nothing to keep.
        </FormNote>
      )}
    </>
  )

  if (!read.data)
    return (
      <SettingUnread
        id="rollback-watch"
        title="After a release goes live"
        what="the rollback terms"
        read={read}
        rows={3}
        state={state}
      >
        {fields}
      </SettingUnread>
    )
  return (
    <Answered by={read}>
      <SettingForm
        name="Rollback watch"
        onSave={save}
        dirty={draft.dirty}
        changes={draft.changes}
        saving={draft.saving}
        invalid={invalid}
        canEdit={canEdit}
        onDiscard={draft.discard}
        error={error}
      >
        <SettingSection
          id="rollback-watch"
          title="After a release goes live"
          state={state}
          status={settingStatus({ dirty: draft.dirty })}
        >
          {fields}
        </SettingSection>
      </SettingForm>
    </Answered>
  )
}
