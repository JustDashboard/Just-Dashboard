"use client"

import { Copy } from "@/components/icons"
import { cn } from "@/lib/utils"
import type { DeploymentGitWatch } from "@/lib/types"
import { copyText } from "@/lib/clipboard"
import { Field } from "@/components/form"
import { Well } from "@/components/panel"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { SettingSection } from "@/components/settings/setting-card"
import { SettingsPage } from "@/components/settings/settings-page"
import { useConfiguration } from "@/components/deploy/settings/use-configuration"
import { useProject } from "@/components/deploy/project-context"
import { TrafficAlerts } from "@/components/deploy/settings/traffic-alerts"
import { Previews } from "@/components/deploy/settings/automation/previews"
import {
  ScheduleSheet,
  Schedules,
  useScheduleSheet,
} from "@/components/deploy/settings/automation/schedules"
import {
  WebhookSheet,
  Webhooks,
  sourceHint,
  useWebhookSheet,
} from "@/components/deploy/settings/automation/webhooks"
import {
  useAutomation,
  type Automation,
} from "@/components/deploy/settings/automation/use-automation"

/**
 * Automation — what deploys the project by itself, on what clock, what a pull
 * request gets before it is merged, and who is told when its traffic goes
 * wrong.
 *
 * It opens on one line naming what deploys it by itself, then lays the four
 * blocks out as the other settings pages do: each head over its block, carrying what its
 * block currently is as data, the webhooks, schedules and previews as cards
 * that open their own sheets, and the alert rules as sentences.
 *
 * A head's state is one line — how many there are, how many are off, who is
 * told — and holds nothing its cards already say; its far end
 * holds the one button that adds to the block, as every settings head does.
 * The counts sat beside that button at 11px, a second line of data in a
 * second place, and the state under the title restated what the first card
 * said: the repository, the timezone, the sentence about what a webhook is.
 *
 * Every block reads from one set of polls (`useAutomation`), so the opening
 * line and the lists agree. The Add webhook and Add schedule sheets are held
 * here rather than in their blocks: the previews' "Turn on previews" opens one
 * too, and a configuration re-read under them never empties a half-filled form.
 *
 * A legacy Compose project keeps only its original signed hook and its alerts;
 * the rest belongs to the persistent engine.
 */
export function AutomationSettings({
  projectId,
  environmentId,
}: {
  projectId: number
  environmentId: number
}) {
  const project = useProject()
  const state = useConfiguration(projectId, environmentId)
  const automation = useAutomation(projectId, environmentId, project.normalized)
  const summary = project.detail.deployment
  const source = sourceHint(state.configuration?.source ?? project.configuration?.source, summary)
  const webhookSheet = useWebhookSheet(source)
  const scheduleSheet = useScheduleSheet(projectId, environmentId)
  const watching =
    project.gitWatch && project.gitWatch.status !== "not_applicable" ? project.gitWatch : undefined
  // Previews are made from production and traffic alerts watch its route;
  // staging's own automation is its branch, webhooks and schedules.
  const staging = project.environment === "staging"

  return (
    <>
      <SettingsPage state={state}>
        {() =>
          project.normalized ? (
            <>
              <SettingSection
                id="wiring"
                title="What deploys it"
                state={<WhatDeploys automation={automation} watching={watching} />}
              />
              <Webhooks
                projectId={projectId}
                environmentId={environmentId}
                automation={automation}
                sheet={webhookSheet}
              />
              <Schedules
                projectId={projectId}
                environmentId={environmentId}
                automation={automation}
                sheet={scheduleSheet}
              />
              {!staging && (
                <>
                  <Previews
                    projectId={projectId}
                    automation={automation}
                    source={source}
                    onTurnOn={() => webhookSheet.openAdd({ preview: true })}
                  />
                  <TrafficAlerts projectId={projectId} automation={automation} />
                </>
              )}
            </>
          ) : (
            <>
              <LegacyHook />
              <TrafficAlerts projectId={projectId} automation={automation} />
            </>
          )
        }
      </SettingsPage>
      {project.normalized && (
        <>
          <WebhookSheet
            projectId={projectId}
            environmentId={environmentId}
            sheet={webhookSheet}
            source={source}
            onSaved={automation.refresh}
          />
          <ScheduleSheet
            projectId={projectId}
            environmentId={environmentId}
            sheet={scheduleSheet}
            onSaved={automation.refresh}
          />
        </>
      )}
    </>
  )
}

/**
 * What deploys it by itself, as the line under the section's title: the
 * branch it watches, or that only Deploy does. Webhooks and schedules are
 * named by their own sections under it, so the line does not list them again.
 *
 * Until the lists land it holds a blank line rather than nothing, so the
 * sections under it do not move when the words arrive (D11). A project with
 * nothing wired was once a diagram of empty rings; the sections below offer
 * the same senders by their buttons.
 */
function WhatDeploys({
  automation,
  watching,
}: {
  automation: Automation
  watching?: DeploymentGitWatch
}) {
  const { triggers, schedules } = automation
  const read = triggers.data !== undefined && schedules.data !== undefined
  const line =
    watching?.automatic && watching.branch ? (
      <>
        Each push to <span className="font-mono">{watching.branch}</span>
        {watching.status === "awaiting_first_deployment"
          ? ", after the first deployment"
          : watching.status === "watching"
            ? `, read every ${watching.intervalSeconds} s`
            : ", once the branch can be read"}
      </>
    ) : !read ? undefined : triggers.data?.length === 0 && schedules.data?.length === 0 ? (
      // General's Automatic deployment says it in the same words.
      "Only when you press Deploy"
    ) : (
      "Its webhooks and schedules only"
    )
  const key =
    watching?.automatic && watching.branch
      ? `push-${watching.status}`
      : !read
        ? "none"
        : String(line)
  return (
    <span key={key} className={cn("block", line && "animate-rise")}>
      {line ?? "\u00a0"}
    </span>
  )
}

/**
 * The signed hook a legacy Compose project was created with: whether it is
 * on, and its address to copy.
 */
function LegacyHook() {
  const project = useProject()
  const record = project.detail.project
  // Drawn only once the configuration has been read in the browser.
  const origin = window.location.origin
  return (
    <SettingSection
      title="Legacy deployment hook"
      state={
        <Status
          tone={record.enabled ? "running" : "stopped"}
          label={record.enabled ? "Enabled" : "Disabled"}
        />
      }
    >
      {record.hookUrl ? (
        <Field
          label="Hook URL"
          trailing={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => void copyText(`${origin}${record.hookUrl}`, "Hook URL copied")}
            >
              <Copy /> Copy
            </Button>
          }
        >
          {/* Whole, as it is copied and as the webhook sheets show theirs; the
              path is its own element, the part the hook is known by. */}
          <Well className="break-all select-all">
            <span className="text-muted-foreground">{origin}</span>
            <span>{record.hookUrl}</span>
          </Well>
        </Field>
      ) : (
        <p className="text-hint text-muted-foreground">No hook URL is available.</p>
      )}
    </SettingSection>
  )
}
