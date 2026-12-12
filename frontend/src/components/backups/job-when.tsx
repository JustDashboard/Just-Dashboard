"use client"

import { bytes } from "@/lib/format"
import type { BackupJob } from "@/lib/types"
import { Disclosure, Field, FieldRow, OptionList, OptionRow } from "@/components/form"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ScheduleBuilder } from "@/components/schedule-builder"
import type { JobDraft } from "@/components/backups/job-draft"

/**
 * When a backup runs, how many are kept, and what it is called. The schedule
 * is the shared builder's words (every day, at three); how long archives are
 * kept is two numbers beside each other, which is the whole rule.
 *
 * The application recovery check is here too, folded away: a container that
 * opens each restored backup and proves the application reads it. It asks for
 * an image digest and a command, which a person making their first backup has
 * no answer to and does not need one for.
 */
export function WhenFields({
  draft,
  onChange,
  opened,
  create,
  timeZone,
}: {
  draft: JobDraft
  onChange: (patch: Partial<JobDraft>) => void
  /** The job being edited, as it was saved. */
  opened?: BackupJob
  /** A job being made: it is named here and may take its first backup now. */
  create?: boolean
  /**
   * The zone the server fires schedules in (the coverage report's), so the
   * next runs are said on its clock and not this browser's.
   */
  timeZone?: string
}) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <ScheduleBuilder
        fields={draft.schedule}
        onChange={(schedule) => onChange({ schedule })}
        idPrefix="job"
        label="Runs"
        timeZone={timeZone || undefined}
        manual
      />
      <FieldRow>
        <Field label="Keep the last" htmlFor="job-retention" hint="Backups. 0 keeps every one.">
          <Input
            id="job-retention"
            type="number"
            min={0}
            inputMode="numeric"
            value={draft.retention}
            onChange={(event) => onChange({ retention: event.target.value })}
            className="font-mono"
          />
        </Field>
        <Field
          label="And none older than"
          htmlFor="job-retention-days"
          hint="Days. 0 keeps by count alone; the newest is always kept."
        >
          <Input
            id="job-retention-days"
            type="number"
            min={0}
            inputMode="numeric"
            value={draft.retentionDays}
            onChange={(event) => onChange({ retentionDays: event.target.value })}
            className="font-mono"
          />
        </Field>
      </FieldRow>
      <Field label="Name" htmlFor="job-name">
        <Input
          id="job-name"
          value={draft.name}
          maxLength={120}
          onChange={(event) => onChange({ name: event.target.value, named: true })}
          autoComplete="off"
        />
      </Field>
      {create && (
        <OptionList>
          <OptionRow
            title="Take the first backup now"
            checked={draft.runNow}
            onCheckedChange={(runNow) => onChange({ runNow })}
          />
        </OptionList>
      )}
      <Disclosure
        quiet
        summary="Recovery check"
        facts={
          draft.recoveryEnabled
            ? draft.recoveryAutomatic
              ? "restores every backup into a container and checks it"
              : "restores a backup into a container and checks it, when asked"
            : "off"
        }
      >
        <RecoveryFields draft={draft} onChange={onChange} opened={opened} />
      </Disclosure>
    </div>
  )
}

function RecoveryFields({
  draft,
  onChange,
  opened,
}: {
  draft: JobDraft
  onChange: (patch: Partial<JobDraft>) => void
  opened?: BackupJob
}) {
  return (
    <OptionList>
      <OptionRow
        title="Application recovery check"
        hint="Restored sources appear at /restore/source-0001, /restore/source-0002, in order. The checker opens the restored data, verifies its schema and canary record, prints the expected result and exits 0."
        checked={draft.recoveryEnabled}
        onCheckedChange={(recoveryEnabled) => onChange({ recoveryEnabled })}
      >
        <div className="space-y-3">
          <Field
            label="Application image digest"
            htmlFor="job-recovery-image"
            hint="Keep or pull this exact image on the server before checking."
          >
            <Input
              id="job-recovery-image"
              value={draft.recoveryImage}
              onChange={(event) => onChange({ recoveryImage: event.target.value })}
              placeholder="sha256:… or registry/app@sha256:…"
              spellCheck={false}
              className="font-mono text-xs"
            />
          </Field>
          <Field
            label="Checker executable and arguments (one per line)"
            htmlFor="job-recovery-command"
          >
            <Textarea
              id="job-recovery-command"
              value={draft.recoveryCommand}
              onChange={(event) => onChange({ recoveryCommand: event.target.value })}
              rows={3}
              spellCheck={false}
              className="font-mono text-xs"
              placeholder={"/app/check-recovery\n/restore/source-0001"}
            />
          </Field>
          <FieldRow>
            <Field label="Expected schema version" htmlFor="job-recovery-schema">
              <Input
                id="job-recovery-schema"
                value={draft.recoverySchema}
                onChange={(event) => onChange({ recoverySchema: event.target.value })}
              />
            </Field>
            <Field
              label="Expected canary output"
              htmlFor="job-recovery-output"
              hint="Only its SHA-256 fingerprint is saved."
            >
              <Input
                id="job-recovery-output"
                value={draft.expectedOutput}
                onChange={(event) => onChange({ expectedOutput: event.target.value })}
                placeholder={
                  opened?.recovery
                    ? "Blank keeps the saved fingerprint"
                    : "schema-v1:canary-present"
                }
              />
            </Field>
          </FieldRow>
          <OptionList>
            <OptionRow
              title="Verify after every successful backup"
              hint={`Each check is limited to ${opened?.recovery?.timeoutSeconds ?? 60} seconds and ${bytes(opened?.recovery?.maxBytes ?? 16 * 1024 ** 3)} of restored data.`}
              checked={draft.recoveryAutomatic}
              onCheckedChange={(recoveryAutomatic) => onChange({ recoveryAutomatic })}
            />
          </OptionList>
        </div>
      </OptionRow>
    </OptionList>
  )
}
