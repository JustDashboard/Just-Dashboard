"use client"

import { StaleNotice } from "@/components/stale"
import Link from "next/link"
import { useEffect, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Notes, RefreshClockwise, SettingsSliders, Wrench } from "@/components/icons"
import { WireMark } from "@/components/wire/wire"
import { IdentityHeader } from "@/components/identity-header"
import { Fact } from "@/components/fact-line"
import { Ago } from "@/components/ago"
import { PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, EmptyState, ErrorState, NeedsAdmin } from "@/components/state"
import { Status } from "@/components/status-dot"
import { ChipCount, FilterChip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { VerbMenu } from "@/components/verbs"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { plural } from "@/lib/format"
import {
  diagnosticFinished,
  diagnosticReading,
  type DiagnosticRetention,
  type DiagnosticRun,
} from "@/lib/network/diagnostics"
import {
  RUN_SCOPE_WORDS,
  runChips,
  runCounts,
  runMatches,
  runRequestLine,
  runTool,
  type RunScope,
} from "@/lib/network/runs-view"
import { useSessionState, useViewState } from "@/lib/view-state"
import { DiagnosticFacts, toolGlyph } from "./diagnostic-marks"
import { StateMark } from "@/components/product-logo"

import { useRunActions } from "./run-actions"
import { RetentionDialog, retentionWords } from "./run-retention"

/** Remember the list's search and chip when returning from a run. */
const RUN_QUERY_KEY = "network.runs.query"
const RUN_SCOPE_KEY = "network.runs.scope"

export const runHref = (id: string, tab?: string) =>
  `/network/runs/${encodeURIComponent(id)}${tab && tab !== "result" ? `?tab=${tab}` : ""}`

/** Both the list and a run's Compare view need the retained inventory. */
export function useRunInventory(enabled: boolean, interval: number) {
  return usePoll(
    (signal) => get<DiagnosticRun[]>("/network/diagnostics/", undefined, signal),
    interval,
    [enabled],
    { enabled },
  )
}

function useRunList(enabled: boolean) {
  const [query, setQuery] = useSessionState(RUN_QUERY_KEY, "")
  const [chosen, setScope] = useSessionState<RunScope>(RUN_SCOPE_KEY, "all")
  const [hadChips, rememberChips] = useViewState("network.runs.hadChips", false)
  const poll = useRunInventory(enabled, 2500)
  const runs = poll.data ?? []
  const counts = runCounts(runs)
  const chips = runChips(counts, chosen)
  // A filter that disappeared with the last failed or running job cannot hide the list.
  const scope = chips.length ? chosen : "all"
  const hasChips = chips.length > 0
  useEffect(() => {
    if (!poll.data) return
    if (hadChips !== hasChips) rememberChips(hasChips)
    if (scope !== chosen) setScope(scope)
  }, [poll.data, hadChips, hasChips, rememberChips, scope, chosen, setScope])
  return {
    poll,
    runs,
    shown: runs.filter((run) => runMatches(run, scope, query)),
    counts,
    chips,
    hadChips,
    query,
    setQuery,
    scope,
    setScope,
  }
}

/** The list's chips: what the four tiles counted, now what narrows the list. */
function RunChips({ list }: { list: ReturnType<typeof useRunList> }) {
  return (
    <div role="group" aria-label="Run states" className="flex flex-wrap gap-1.5">
      {list.chips.map((scope) => (
        <FilterChip
          key={scope}
          selected={list.scope === scope}
          onClick={() => list.setScope(scope)}
        >
          {RUN_SCOPE_WORDS[scope]}
          <ChipCount>{list.counts[scope]}</ChipCount>
        </FilterChip>
      ))}
    </div>
  )
}

/**
 * Reading register: the diagnostics a tool kept, what each found, and the
 * probes the watch list checks on its schedule.
 *
 * It opened on four grey tiles counting run states over a framed list beside
 * an inspector. The counts are the list's chips now, the running count the
 * identity line's state, and a run is a page of its own (`run-page.tsx`).
 */
export function SavedRuns({ watched }: { watched: React.ReactNode }) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const router = useRouter()
  const params = useSearchParams()
  // The address that selected a run beside the list — Tools' Run and save,
  // a block's incident, a capture's related run — opens its page.
  const legacy = params.get("run")
  useEffect(() => {
    if (legacy) router.replace(runHref(legacy))
  }, [legacy, router])
  const list = useRunList(admin && !legacy)
  const [retention, setRetention] = useState(false)
  const policy = usePoll(
    (signal) => get<DiagnosticRetention>("/network/diagnostics/policy", undefined, signal),
    60_000,
    [admin],
    { enabled: admin },
  )

  if (!admin)
    return (
      <>
        <PageContext title="Saved runs" />
        <NeedsAdmin
          what="Saved diagnostics"
          why="Kept runs can hold private targets and decoded packet fields."
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/network/tools">Run a tool</Link>
            </Button>
          }
        />
        {watched}
      </>
    )

  const { poll, runs, shown } = list
  const running = list.counts.running
  return (
    <>
      <PageContext title="Saved runs" />
      <IdentityHeader
        label="About saved runs"
        loading={!poll.data && !poll.error}
        fallback={Notes}
        title="Saved runs"
        state={
          poll.data ? (
            running > 0 ? (
              <Status tone="running" label={`${running} running`} />
            ) : (
              <Status tone="stopped" label="Nothing running" />
            )
          ) : poll.error ? (
            <Status tone="unknown" label="Not read" />
          ) : (
            true
          )
        }
        facts={
          poll.data ? (
            <>
              {/* What needs a look leads, so a phone's one line keeps it. */}
              {list.counts.failed > 0 && (
                <Fact className="text-warning">{list.counts.failed} failed</Fact>
              )}
              <Fact className="numeric">{plural(runs.length, "run")} kept</Fact>
              {policy.data && <Fact>{retentionWords(policy.data)}</Fact>}
            </>
          ) : poll.error ? (
            <span>&nbsp;</span>
          ) : undefined
        }
        command={
          <Button asChild size="sm">
            <Link href="/network/tools">
              <Wrench className="size-3.5" />
              Run a tool
            </Link>
          </Button>
        }
        menu={
          <VerbMenu
            label="Saved run actions"
            verbs={[
              { key: "refresh", label: "Refresh", icon: RefreshClockwise, run: poll.refresh },
              {
                key: "retention",
                label: "Retention policy",
                icon: SettingsSliders,
                run: () => setRetention(true),
              },
            ]}
          />
        }
      />
      {poll.data && (
        <StaleNotice
          error={poll.error}
          refresh={poll.refresh}
          lastSuccess={poll.lastSuccess}
          reading="saved diagnostic runs"
        />
      )}
      {!poll.data && poll.error ? (
        <ErrorState error={poll.error} onRetry={poll.refresh} retryable />
      ) : poll.data && runs.length === 0 ? (
        <EmptyState
          // What would be kept here: the tools, by the glyphs their runs are listed under.
          mark={
            <span aria-hidden className="flex items-center gap-1.5">
              {(["dns", "ping", "port", "tls"] as const).map((tool) => {
                const Glyph = toolGlyph({ request: { tool } })
                return (
                  <WireMark key={tool} tone="logo" size="sm">
                    <Glyph />
                  </WireMark>
                )
              })}
            </span>
          }
          title="No saved runs"
          description="Run a tool and save it to keep its result, rerun it and compare."
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/network/tools">
                <Wrench className="size-3.5" />
                Run a tool
              </Link>
            </Button>
          }
        />
      ) : (
        <Panel aria-label="Runs">
          <PanelHeader
            title="Runs"
            actions={
              <SearchInput
                value={list.query}
                onChange={(event) => list.setQuery(event.target.value)}
                placeholder="Name, tool or target"
                aria-label="Search the saved runs"
              />
            }
          />
          <PanelBody className="space-y-3">
            {list.chips.length > 0 && <RunChips list={list} />}
            {!poll.data && list.hadChips && <div aria-hidden className="h-7" />}
            {!poll.data ? (
              <ChoiceListSkeleton rows={4} lines={2} />
            ) : shown.length === 0 ? (
              <EmptyNote
                action={{
                  label: "Show every run",
                  onClick: () => {
                    list.setQuery("")
                    list.setScope("all")
                  },
                }}
              >
                No run matches.
              </EmptyNote>
            ) : (
              <ChoiceList aria-label="Saved runs">
                {shown.map((run) => (
                  <RunRow key={run.id} run={run} onChanged={poll.refresh} />
                ))}
              </ChoiceList>
            )}
          </PanelBody>
        </Panel>
      )}
      {watched}
      <RetentionDialog
        open={retention}
        onOpenChange={setRetention}
        policy={policy.data}
        error={policy.error}
        onRetry={policy.refresh}
        onChanged={() => {
          policy.refresh()
          poll.refresh()
        }}
      />
    </>
  )
}

function RunRow({ run, onChanged }: { run: DiagnosticRun; onChanged: () => void }) {
  const router = useRouter()
  const reading = diagnosticReading(run)
  const actions = useRunActions(run, {
    onChanged,
    onRerun: (id) => router.push(runHref(id)),
    onDeleted: onChanged,
    page: false,
  })
  return (
    <ChoiceRow
      workspaceItem={{ id: run.id, name: run.name }}
      leading={<StateMark glyph={toolGlyph(run)} tone={reading.tone} />}
      title={run.name}
      verb={`Open ${run.name}`}
      href={runHref(run.id)}
      busy={!diagnosticFinished(run)}
      description={
        <DiagnosticFacts
          tone={reading.tone}
          state={reading.label}
          subject={runTool(run)}
          target={runRequestLine(run)}
        />
      }
      trailing={
        <span className="flex items-center gap-4">
          {/* How long ago, as rows say it everywhere; the instant is its title. */}
          <Ago
            at={run.createdAt}
            units={2}
            live={false}
            className="w-24 truncate text-right text-hint text-muted-foreground @max-4xl/choice:hidden"
          />
          <span className="flex w-44 justify-end @max-2xl/choice:hidden">
            <Status label={reading.label} tone={reading.tone} />
          </span>
        </span>
      }
      actions={
        <>
          <VerbMenu label={`Actions for ${run.name}`} verbs={actions.verbs} />
          {actions.dialogs}
        </>
      }
    />
  )
}

/**
 * Nothing watched yet: the one empty note, and the step that makes one — a
 * port check on Tools, watched from its result. The step goes somewhere, so
 * it is a link where `EmptyNote`'s own action is a button.
 */
export function WatchedProbesEmpty() {
  return (
    <EmptyNote as="div">
      No probe is watched.
      <span className="mt-2 flex justify-center">
        <Button asChild size="xs" variant="ghost">
          <Link href="/network/tools?tool=port">Port check</Link>
        </Button>
      </span>
    </EmptyNote>
  )
}
