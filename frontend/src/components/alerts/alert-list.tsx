"use client"

import type { ReactNode } from "react"
import {
  ALL_CLEAR_HEIGHT,
  SubjectCard,
  type AlertSubjectView,
} from "@/components/alerts/alert-parts"
import { ALERT_CARDS, KindTile, PAIRED_HEAD } from "@/components/alerts/kit"
import { groupSubjects, type AlertKinds, type AlertRuleView } from "@/components/alerts/kinds"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Status } from "@/components/status-dot"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbActions, type Verb } from "@/components/verbs"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"

type RuleLine = {
  condition: string
  audience: ReactNode
  /** Why the rule cannot read its subject. Takes the condition's place in the row. */
  warning?: string
  /** A source-specific state for an enabled rule that is not firing. */
  status?: ReactNode
  onEdit: () => void
  verbs: Verb[]
}

/**
 * The host and proxy read down in the same order, with history and channels
 * beside the rules on a wide screen. Each page supplies its own evidence,
 * audience, commands and empty states. Nothing here fetches or writes a rule.
 */
export function AlertList<
  K extends string,
  R extends AlertRuleView<K> & { id: number },
  S extends AlertSubjectView & { ruleId: number; kind: K },
>({
  kinds,
  engine,
  rules,
  subjects,
  admin,
  waiting,
  busy,
  onMute,
  subjectHref,
  firingActions,
  quiet,
  lineFor,
  emptyCount,
  belowRules,
  children,
}: {
  kinds: AlertKinds<K>
  engine?: string
  rules: R[]
  subjects: S[]
  admin: boolean
  waiting?: boolean
  busy?: string
  onMute: (subject: S, muted: boolean) => void
  subjectHref?: (subject: S) => string | undefined
  firingActions: ReactNode
  quiet: ReactNode
  lineFor: (rule: R) => RuleLine
  emptyCount?: ReactNode
  belowRules?: ReactNode
  /** The second column, after the active readings, rules and mutes on a phone. */
  children: ReactNode
}) {
  const { active, muted, firingByRule } = groupSubjects(subjects)
  const paused = rules.filter((rule) => !rule.enabled).length
  const card = (subject: S) => (
    <SubjectCard
      key={`${subject.ruleId}:${subject.subject}`}
      subject={subject}
      href={subjectHref?.(subject)}
      kindLabel={kinds.kinds[subject.kind]?.label ?? subject.kind}
      tile={(tone) => <KindTile kinds={kinds} kind={subject.kind} engine={engine} tone={tone} />}
      admin={admin}
      busy={busy === `mute:${subject.ruleId}:${subject.subject}`}
      onMute={(on) => onMute(subject, on)}
    />
  )

  const row = (rule: R) => {
    const fires = firingByRule.get(rule.id) ?? 0
    const { label } = kinds.kinds[rule.kind]
    const line = lineFor(rule)
    return (
      <ChoiceRow
        key={rule.id}
        leading={
          <KindTile
            kinds={kinds}
            kind={rule.kind}
            engine={engine}
            tone={fires > 0 ? "danger" : undefined}
            className={cn(!rule.enabled && "opacity-50 grayscale")}
          />
        }
        title={label}
        verb={`Edit ${label}`}
        onSelect={admin ? line.onEdit : undefined}
        disabled={!admin}
        description={
          line.warning ? (
            <span className="text-warning" title={`${line.condition}. ${line.warning}`}>
              {line.warning}
            </span>
          ) : (
            <>
              {line.condition}
              {" · "}
              {line.audience}
            </>
          )
        }
        trailing={
          !rule.enabled ? (
            <Status tone="stopped" label="Paused" />
          ) : fires > 0 ? (
            <Status tone="danger" label={`${fires} firing`} />
          ) : (
            (line.status ?? <Status tone="running" label="Watching" />)
          )
        }
        actions={
          admin && (
            <VerbActions
              dim
              verbs={line.verbs}
              menuLabel={`Actions for ${label}, ${line.condition}`}
            />
          )
        }
      />
    )
  }

  return (
    <div
      data-slot="alert-list"
      className="grid min-w-0 items-start gap-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] 2xl:gap-x-10 [&>*]:min-w-0"
    >
      <div className="min-w-0 space-y-8">
        <Panel plain aria-label="Firing">
          <PanelHeader title="Firing" className={PAIRED_HEAD} actions={firingActions} />
          <PanelBody className={ALERT_CARDS}>
            {waiting ? (
              <Skeleton className={cn(ALL_CLEAR_HEIGHT, "rounded-xl")} />
            ) : active.length === 0 ? (
              quiet
            ) : (
              <ul aria-label="Firing" className="animate-rise space-y-2">
                {active.map(card)}
              </ul>
            )}
          </PanelBody>
        </Panel>
        <Panel plain aria-label="Rules">
          <PanelHeader
            title="Rules"
            className={PAIRED_HEAD}
            count={
              rules.length > 0
                ? `${plural(rules.length, "rule")}${paused > 0 ? ` · ${paused} paused` : ""}`
                : emptyCount
            }
          />
          <PanelBody className="space-y-3">
            {waiting ? (
              <div aria-hidden className="space-y-2">
                {[0, 1, 2].map((index) => (
                  <Skeleton key={index} className="h-15.5 rounded-xl" />
                ))}
              </div>
            ) : (
              <>
                {rules.length > 0 && (
                  <ChoiceList aria-label="Alert rules" className="animate-rise">
                    {rules.map(row)}
                  </ChoiceList>
                )}
                {belowRules}
              </>
            )}
          </PanelBody>
        </Panel>
        {muted.length > 0 && (
          <Panel plain aria-label="Muted">
            <PanelHeader
              title="Muted"
              className={PAIRED_HEAD}
              count={`${muted.length} nobody is told about`}
            />
            <PanelBody className={ALERT_CARDS}>
              <ul aria-label="Muted" className="space-y-2">
                {muted.map(card)}
              </ul>
            </PanelBody>
          </Panel>
        )}
      </div>
      <div className="min-w-0 space-y-8">{children}</div>
    </div>
  )
}
