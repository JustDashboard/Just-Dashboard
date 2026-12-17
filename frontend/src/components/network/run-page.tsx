"use client"

import { StaleNotice } from "@/components/stale"
import { useState } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { Notes } from "@/components/icons"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { IdentityHeader } from "@/components/identity-header"
import { Bone } from "@/components/bone"
import { Fact } from "@/components/fact-line"
import { Page, PageContext } from "@/components/page"
import { EmptyState, ErrorState, NeedsAdmin } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { VerbMenu } from "@/components/verbs"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { ApiError, get } from "@/lib/api"
import { relativeTime, timestamp } from "@/lib/format"
import {
  diagnosticCompatible,
  diagnosticDuration,
  diagnosticFinished,
  diagnosticReading,
  type DiagnosticRun,
} from "@/lib/network/diagnostics"
import { runRequestLine, runTool } from "@/lib/network/runs-view"
import { toolGlyph } from "./diagnostic-marks"
import { StateMark } from "@/components/product-logo"

import { useRunActions } from "./run-actions"
import { RunComparison } from "./run-comparison"
import { RunHistory } from "./run-history"
import { RunDetails, RunResult } from "./run-inspector"
import { runHref, useRunInventory } from "./saved-runs"
import { decodeSegment } from "@/lib/route-params"

const TABS = ["result", "compare", "history", "details"] as const
type Tab = (typeof TABS)[number]

const BACK = { href: "/network/runs", label: "Saved runs" }

/**
 * One saved run, as a place of its own (the process page's shape): a way
 * back, the run's line with Rerun as its command, and its views — the result
 * the tool drew, the comparison with an earlier run of the same request, the
 * history of that request, and the request's own record.
 */
export function RunPage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const params = useParams<{ id: string }>()
  const id = decodeSegment(params.id)
  if (!admin)
    return (
      <Page>
        <PageContext back={BACK} title="Saved run" />
        <NeedsAdmin
          what="Saved diagnostics"
          why="Kept runs can hold private targets and decoded packet fields."
        />
      </Page>
    )

  return <RunMain key={id} id={id} />
}

function RunMain({ id }: { id: string }) {
  const [tab, setTab] = useDetailTab(TABS, { remember: "network.run.tab" })
  // The Compare view needs every matching request, regardless of the list's filters.
  const inventory = useRunInventory(true, 5000)
  const [done, setDone] = useState(false)
  const poll = usePoll(
    (signal) =>
      get<DiagnosticRun>(`/network/diagnostics/${encodeURIComponent(id)}`, undefined, signal),
    // A run that has ended changes only by its name; it is read again slowly
    // in case it is renamed elsewhere, deleted or expires.
    done ? 15_000 : 2500,
    [id],
  )
  const refresh = () => {
    poll.refresh()
    inventory.refresh()
  }
  const run = poll.data
  const finished = run ? diagnosticFinished(run) : false
  if (finished !== done) setDone(finished)
  const missing = poll.error instanceof ApiError && poll.error.status === 404

  const frame = {
    name: "Saved run",
    stateKey: "network.run.page",
    refresh,
    back: BACK,
    title: run?.name ?? "Saved run",
  }

  if (!run)
    return (
      <DetailPage
        {...frame}
        identity={
          !poll.error && (
            <IdentityHeader
              loading
              fallback={Notes}
              state={<Bone className="w-24 text-body" />}
              command
              menu={false}
            />
          )
        }
      >
        {missing ? (
          <EmptyState
            icon={Notes}
            title="No saved run with that ID is kept"
            description="Runs past the retention policy are erased, and a deleted one is gone."
            action={
              <Button asChild size="sm" variant="outline">
                <Link href="/network/runs">All saved runs</Link>
              </Button>
            }
          />
        ) : poll.error ? (
          <ErrorState error={poll.error} onRetry={poll.refresh} retryable />
        ) : (
          <LoadingRows rows={4} />
        )}
      </DetailPage>
    )

  return (
    <RunView
      run={run}
      runs={inventory.data ?? []}
      tab={tab}
      setTab={setTab}
      frame={frame}
      warning={
        <StaleNotice
          error={poll.error}
          refresh={poll.refresh}
          lastSuccess={poll.lastSuccess}
          reading="diagnostic result"
        />
      }
      onChanged={refresh}
    />
  )
}

function RunView({
  run,
  runs,
  tab,
  setTab,
  frame,
  warning,
  onChanged,
}: {
  run: DiagnosticRun
  runs: DiagnosticRun[]
  tab: Tab
  setTab: (tab: string) => void
  frame: Omit<React.ComponentProps<typeof DetailPage>, "identity" | "children">
  warning: React.ReactNode
  onChanged: () => void
}) {
  const router = useRouter()
  const actions = useRunActions(run, {
    onChanged,
    onRerun: (id) => router.push(runHref(id, tab)),
    onDeleted: () => {
      onChanged()
      router.push("/network/runs")
    },
    page: true,
  })
  const reading = diagnosticReading(run)
  const finished = diagnosticFinished(run)
  const comparable = finished && run.hasResult
  const candidates = comparable ? runs.filter((other) => diagnosticCompatible(other, run)) : []
  const views = [
    { key: "result", label: "Result" },
    ...(comparable ? [{ key: "compare", label: "Compare", count: candidates.length }] : []),
    ...(comparable && run.kind !== "investigation" ? [{ key: "history", label: "History" }] : []),
    { key: "details", label: "Details" },
  ]
  const shown = views.some((view) => view.key === tab) ? tab : "result"
  const command = actions.verbs.find((verb) => verb.key === "rerun" || verb.key === "cancel")
  const menu = actions.verbs.filter((verb) => verb !== command)
  return (
    <section aria-label="Saved diagnostic" className="min-w-0 xl:h-full">
      <DetailPage
        {...frame}
        identity={
          <>
            <IdentityHeader
              label={`About ${run.name}`}
              logo={<StateMark glyph={toolGlyph(run)} tone={reading.tone} size="lg" />}
              title={<span className="truncate">{run.name}</span>}
              state={<Status label={reading.label} tone={reading.tone} className="text-body" />}
              facts={
                <>
                  <Fact className="text-foreground">{runTool(run)}</Fact>
                  <Fact mono className="truncate">
                    {runRequestLine(run)}
                  </Fact>
                  {run.scope.vantage !== "dashboard_host" && (
                    <Fact className="truncate">
                      from {run.scope.source || run.scope.vantage.replaceAll("_", " ")}
                    </Fact>
                  )}
                  {finished && diagnosticDuration(run) !== "Not recorded" && (
                    <Fact className="numeric">{diagnosticDuration(run)}</Fact>
                  )}
                  <Fact>
                    <time
                      dateTime={run.createdAt}
                      title={timestamp(run.createdAt)}
                      className="numeric"
                    >
                      {relativeTime(run.createdAt)}
                    </time>
                  </Fact>
                </>
              }
              command={
                command && (
                  <Button
                    size="sm"
                    variant={command.key === "cancel" ? "outline" : "default"}
                    disabled={command.disabled}
                    pending={actions.busy === command.key}
                    onClick={command.run}
                  >
                    <command.icon className="size-3.5" />
                    {command.label}
                  </Button>
                )
              }
              menu={<VerbMenu verbs={menu} label="Run actions" />}
            />
            {warning}
            {actions.error && <ErrorState error={actions.error} />}
            {actions.console}
          </>
        }
      >
        <Tabs value={shown} onValueChange={setTab} className="gap-0">
          <ViewTabList
            sticky
            className="max-xl:static"
            label={`Views of ${run.name}`}
            views={views}
            value={shown}
          />
          <TabsContent value="result" className="pt-6">
            {shown === "result" && <RunResult run={run} />}
          </TabsContent>
          <TabsContent value="compare" className="pt-6">
            {shown === "compare" && <RunComparison run={run} runs={runs} />}
          </TabsContent>
          <TabsContent value="history" className="pt-6">
            {shown === "history" && <RunHistory run={run} />}
          </TabsContent>
          <TabsContent value="details" className="pt-6">
            {shown === "details" && <RunDetails run={run} />}
          </TabsContent>
        </Tabs>
        {actions.dialogs}
      </DetailPage>
    </section>
  )
}
