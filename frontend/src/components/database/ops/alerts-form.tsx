"use client"

import { useId, useState } from "react"
import { post, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { DbAlertKind, NotificationChannel } from "@/lib/types"
import { AlertChannels } from "@/components/alerts/alert-channels"
import { RuleEditor } from "@/components/alerts/rule-editor"
import { AlertChoice } from "@/components/alerts/alert-choice"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { Field, FieldRow, FormNote, OptionList, OptionRow } from "@/components/form"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import {
  ALERT_KINDS,
  ALERT_KIND_ORDER,
  cooldownWords,
  draftBody,
  draftErrors,
  draftFor,
  draftRule,
  sentence,
  withKind,
  type AlertDraft,
} from "@/components/database/ops/alerts-model"
import { KIND_GLYPH } from "@/components/database/ops/alerts-rows"
import type { DbAlertRule } from "@/components/database/ops/alerts-types"
import { useDatabase } from "@/components/database/shell/database-context"

/**
 * One rule as a form: which database, what to watch for, its line and how
 * long it must hold, how often it may repeat itself, and who to tell.
 *
 * The kind is picked by its card and decides the unit, which sits inside the
 * line's own edge. A rule for this database is offered what its engine can
 * be watched for; one for every database is offered every kind, and watches
 * the databases that have it. The rule is spoken back at the foot, beside
 * the command that saves it, before it is saved.
 */
export function AlertForm({
  rule,
  kind,
  channels,
  onDone,
  onCancel,
}: {
  rule?: DbAlertRule
  /** The kind a new rule starts as, when the reader chose one to start from. */
  kind?: DbAlertKind
  channels: NotificationChannel[]
  onDone: () => void
  onCancel: () => void
}) {
  const { id, conn, engine } = useDatabase()
  const own = engine.capabilities.alertKinds
  const [draft, setDraft] = useState<AlertDraft>(() =>
    draftFor(rule, kind ?? own[0] ?? "backup_failed", "this"),
  )
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const lineId = useId()
  const minutesId = useId()
  const cooldownId = useId()
  const spec = ALERT_KINDS[draft.kind]
  const errors = tried ? draftErrors(draft) : {}
  const offered = draft.scope === "every" ? ALERT_KIND_ORDER : own

  const change = (next: Partial<AlertDraft>) => setDraft((held) => ({ ...held, ...next }))
  const choose = (next: DbAlertKind) => setDraft((held) => withKind(held, next))
  const scope = (next: AlertDraft["scope"]) =>
    setDraft((held) =>
      next === "this" && !own.includes(held.kind)
        ? withKind({ ...held, scope: next }, own[0])
        : { ...held, scope: next },
    )

  const save = async () => {
    setTried(true)
    setError(undefined)
    if (Object.keys(draftErrors(draft)).length > 0) return
    setSaving(true)
    const body = draftBody(draft, id, rule?.enabled ?? true)
    try {
      if (rule) await put(`/databases/alerts/rules/${rule.id}`, body)
      else await post("/databases/alerts/rules", body)
      notify.success(rule ? "Alert updated" : "Alert added", {
        description: `${sentence(draftRule(draft))}.`,
      })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <RuleEditor
      noValidate
      editing={Boolean(rule)}
      onCancel={onCancel}
      sentence={`${sentence(draftRule(draft))}${draft.scope === "every" ? ", on every database." : "."}`}
      saving={saving}
      onSave={() => void save()}
    >
      <Field label="Watch">
        <ChoiceGrid mode="single" join="always" label="Which databases the alert watches">
          <ChoiceCard
            selected={draft.scope === "this"}
            title={conn.name}
            onClick={() => scope("this")}
          />
          <ChoiceCard
            selected={draft.scope === "every"}
            title="Every database"
            onClick={() => scope("every")}
          />
        </ChoiceGrid>
      </Field>

      <Field label="Watch for">
        <ChoiceGrid
          mode="single"
          label="Alert kind"
          columns={2}
          className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 @max-sm/overlay:grid-cols-1!"
        >
          {offered.map((option) => (
            <AlertChoice
              key={option}
              glyph={KIND_GLYPH[option]}
              label={ALERT_KINDS[option].label}
              hint={ALERT_KINDS[option].hint}
              selected={draft.kind === option}
              onClick={() => choose(option)}
            />
          ))}
        </ChoiceGrid>
        {draft.scope === "every" && !own.includes(draft.kind) && (
          <FormNote className="mt-2 animate-rise">
            {engine.label} has no {ALERT_KINDS[draft.kind].label.toLowerCase()} to watch; the rule
            watches the databases that have one.
          </FormNote>
        )}
      </Field>

      {(spec.line || spec.minutes.max > 0) && (
        <FieldRow>
          {spec.line && (
            <Field
              label={draft.kind === "replication" ? "Behind by more than" : "Above"}
              htmlFor={lineId}
              hint={spec.line.of}
              error={errors.threshold}
              className="animate-rise"
            >
              <InputGroup>
                <InputGroupInput
                  id={lineId}
                  inputMode="decimal"
                  value={draft.threshold}
                  onChange={(event) => change({ threshold: event.target.value })}
                  aria-label="Alert line"
                  className="numeric"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>{spec.unit === "%" ? "%" : "s"}</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </Field>
          )}
          {spec.minutes.max > 0 && (
            <Field
              label={spec.minutes.label}
              htmlFor={minutesId}
              hint={
                draft.kind === "backup_missed"
                  ? "After a run was due."
                  : draft.minutes.trim() === "0" && "Two readings in a row, 30 s apart."
              }
              info={
                draft.kind === "backup_missed"
                  ? "How long after its schedule's time a job may still succeed before it counts as missed."
                  : "How long it must stay over the line before anybody is told. It is read every 30 seconds."
              }
              error={errors.minutes}
            >
              <InputGroup>
                <InputGroupInput
                  id={minutesId}
                  inputMode="numeric"
                  value={draft.minutes}
                  onChange={(event) => change({ minutes: event.target.value })}
                  aria-label={
                    draft.kind === "backup_missed" ? "Grace in minutes" : "Minutes it must hold"
                  }
                  className="numeric"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>min</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </Field>
          )}
        </FieldRow>
      )}

      <Field
        label="Cooldown"
        htmlFor={cooldownId}
        hint={errors.cooldown ? undefined : `Told ${cooldownWords(Number(draft.cooldown) || 0)}.`}
        info="After a message, the same database is not told again until this has passed, however often it crosses and comes back."
        error={errors.cooldown}
      >
        <InputGroup className="sm:max-w-56">
          <InputGroupInput
            id={cooldownId}
            inputMode="numeric"
            value={draft.cooldown}
            onChange={(event) => change({ cooldown: event.target.value })}
            aria-label="Cooldown in minutes"
            className="numeric"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText>min</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      </Field>

      <OptionList>
        <OptionRow
          title="Tell when it is over, too"
          checked={draft.notifyRecovery}
          onCheckedChange={(on) => change({ notifyRecovery: on })}
        />
      </OptionList>

      <AlertChannels
        detail="service"
        channels={channels}
        selected={draft.channels}
        onSelected={(channels) => change({ channels })}
      />

      {error && (
        <FormNote tone="danger" role="alert">
          {error}
        </FormNote>
      )}
    </RuleEditor>
  )
}
