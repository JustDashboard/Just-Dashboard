"use client"

import { Field, FormNote, FormSection, OptionList, OptionRow } from "@/components/form"
import { SECTION_IDS } from "@/components/deploy/new-project/plan-sections"
import { Textarea } from "@/components/ui/textarea"
import { useSessionState } from "@/lib/view-state"
import type { DraftGitPolicy } from "@/components/deploy/new-project/draft"

function linesOf(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
}

/** Decide what can trigger a release before the first push can deploy itself. */
export function AutomaticDeployment({
  branch,
  local,
  policy,
  onChange,
}: {
  branch?: string
  local: boolean
  policy: DraftGitPolicy
  onChange: (policy: DraftGitPolicy) => void
}) {
  // Rendering the trimmed patterns would delete the newline the operator
  // needs to start the next pattern.
  const [patterns, setPatterns] = useSessionState(
    "deploy.new.configure.gitPolicy.include",
    policy.watchInclude.join("\n"),
  )
  const watchesBranch = !local && !branch?.startsWith("refs/tags/")
  return (
    <FormSection id={SECTION_IDS.automatic} title="Automatic deployment" level={2}>
      <OptionList>
        <OptionRow
          title={watchesBranch ? "Deploy new commits automatically" : "Allow automated deployments"}
          checked={policy.automatic}
          onCheckedChange={(automatic) => onChange({ ...policy, automatic })}
        >
          <Field
            label="Only when these paths change"
            htmlFor="watch-include"
            hint="One pattern per line from the repository root. Leave blank for all paths."
          >
            <Textarea
              id="watch-include"
              rows={2}
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              value={patterns}
              placeholder={"apps/web/**\npackages/ui/**"}
              className="font-mono sm:text-xs"
              onChange={(event) => {
                setPatterns(event.target.value)
                onChange({ ...policy, watchInclude: linesOf(event.target.value) })
              }}
            />
          </Field>
        </OptionRow>
        <OptionRow
          title="Report each release as a commit status"
          checked={policy.commitStatuses}
          onCheckedChange={(commitStatuses) => onChange({ ...policy, commitStatuses })}
        />
      </OptionList>
      <FormNote className="wrap-anywhere">
        {!policy.automatic ? (
          "Manual deployments only."
        ) : !watchesBranch ? (
          "Hooks and schedules can deploy this source. There’s no branch to watch."
        ) : (
          <>
            The server watches{" "}
            {branch ? <code className="font-mono text-foreground">{branch}</code> : "the branch"}{" "}
            after the first deployment. You can still deploy manually.
          </>
        )}{" "}
        Change these options in Settings → General.
      </FormNote>
    </FormSection>
  )
}
