"use client"

import { StaleNotice } from "@/components/stale"
import { useCallback, useEffect, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { Fact } from "@/components/fact-line"
import {
  ClockRewind,
  Play,
  RefreshClockwise,
  SettingsSliders,
  Stop,
  Trash,
} from "@/components/icons"
import { Page, PageContext } from "@/components/page"
import { IdentityHeader } from "@/components/identity-header"
import { Panel, PanelHeader } from "@/components/panel"
import { Status } from "@/components/status-dot"
import { ErrorState, NeedsAdmin, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ViewTabList } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { VerbMenu, type Verb } from "@/components/verbs"
import { useConfirm } from "@/components/confirm-dialog"
import { IdentityFacts, IdentityStateLoading } from "@/components/network/identity-facts"

import { KernelObserverPanel } from "@/components/network/kernel-observer"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { del, errorMessage, get, post, put } from "@/lib/api"
import { plural } from "@/lib/format"
import {
  flowDateRange,
  flowReading,
  observerReading,
  yesterdayUTC,
  type FlowReport,
  type FlowSettings,
} from "@/lib/network/flows"
import { FlowCoverage, FlowsKept } from "@/components/network/flows/flows-kept"
import {
  FlowRowReading,
  FlowsTable,
  flowRowKey,
  type FlowFilters,
} from "@/components/network/flows/flows-table"
import { FlowsHours } from "@/components/network/flows/flows-hours"
import { FlowsBoundaries, FlowsSample } from "@/components/network/flows/flows-sample"
import { FlowPolicySheet, type FlowPolicyEdits } from "@/components/network/flows/flows-policy"
import { UTCTime } from "@/components/network/flows/marks"
import {
  FLOW_ANCHOR_VIEW,
  FLOW_VIEWS,
  FLOW_VIEW_NAME,
  flowViewOf,
  type FlowAnchor,
  type FlowViewKey,
} from "@/components/network/flows/views"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"

/** The recorder's two terms, which are saved together, with what was typed over them. */
const withEdits = (settings: FlowSettings, edits: FlowPolicyEdits) => ({
  intervalSeconds: edits.intervalSeconds ?? settings.intervalSeconds,
  retentionDays: edits.retentionDays ?? settings.retentionDays,
})

/**
 * Reading register: the socket recorder, the hours it has kept and what
 * they measured, with its exact owner evidence and its gaps.
 *
 * The recorder owns the state and commands. With no record yet, the three
 * readings explain what starting it will keep. Otherwise the chosen view
 * leads with its evidence. The day’s coverage belongs to the table, the
 * observer state to the recorder, and storage totals across all days to
 * the hour strip and the retained history on the other views.
 * Each reading still reaches its block across views without a Back step.
 */
const VIEW = "flex min-w-0 flex-col gap-8 focus-ring"

export function SocketHistoryPage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const destructive = can("destructive")
  const view = flowViewOf(useSearchParams().get("tab"))
  // Replaced rather than pushed: a view is not a place Back should step through.
  const show = useCallback((next: FlowViewKey) => {
    const url = new URL(window.location.href)
    if (next === "hours") url.searchParams.delete("tab")
    else url.searchParams.set("tab", next)
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  }, [])
  // A line of what is kept opens its view and brings its block up: the block
  // is in the document a frame or two after its view is chosen.
  const jump = useCallback(
    (anchor: FlowAnchor) => {
      show(FLOW_ANCHOR_VIEW[anchor])
      const reach = (tries: number) => {
        const target = document.getElementById(anchor)
        if (target) scrollIntoViewRespectingMotion(target)
        else if (tries > 0) requestAnimationFrame(() => reach(tries - 1))
      }
      requestAnimationFrame(() => reach(10))
    },
    [show],
  )
  const [draft, setDraft] = useState<FlowFilters>({
    day: yesterdayUTC(),
    address: "",
    containerId: "",
  })
  const [filters, setFilters] = useState(draft)
  const range = flowDateRange(filters.day)
  const query = { ...range, address: filters.address, containerId: filters.containerId }
  const read = usePoll<FlowReport>(
    (signal) => get("/network/flows/", query, signal),
    30_000,
    [admin, filters.day, filters.address, filters.containerId],
    { enabled: admin && Boolean(range) },
  )
  const [action, setAction] = useState<"recording" | "export" | "observer" | null>(null)
  const busy = action !== null
  const [actionError, setActionError] = useState("")
  const [policyOpen, setPolicyOpen] = useState(false)
  // What was typed outlives its review, and not its saving.
  const [policyEdit, setPolicyEdit] = useState(0)
  const [selectedKey, setSelectedKey] = useState("")
  const { confirm, dialog } = useConfirm(read, read.data)
  const data = read.data
  const loading = admin && !data && !read.error
  const disabled = busy || Boolean(read.error) || !data
  const observerRetained = Boolean(
    data?.settings.kernelObserverEnabled || data?.kernelObserver.attachmentsRetained,
  )
  const reading = flowReading(data?.status ?? "unavailable")
  const observer = data && observerReading(data.kernelObserver.status)
  // Nothing recorded and nothing kept: the page is what recording would do.
  const untouched = Boolean(
    data &&
    !data.settings.enabled &&
    data.retainedRows === 0 &&
    data.rows.length === 0 &&
    data.coverageHours.length === 0 &&
    !data.recordingSince,
  )
  const rows = data?.rows ?? []
  const selected = rows.find((row) => flowRowKey(row) === selectedKey) ?? rows[0]

  // A review that is open reads the state as it is when it is confirmed, not
  // as it was when it was opened.
  const mutationState = useRef({ data, disabled, destructive })
  useEffect(() => {
    mutationState.current = { data, disabled, destructive }
  }, [data, disabled, destructive])

  const reviewObserver = (enabled: boolean) => {
    if (!data || disabled || !destructive) return
    confirm((now = data) => ({
      title: enabled ? "Activate kernel packet observer" : "Stop kernel packet observer",
      description: enabled
        ? `Observe TCP and UDP transport payload metadata at the declared cgroup hooks. Peer and owner evidence is retained for up to ${now.settings.retentionDays} days with bounded event and storage budgets. Missing events, bytes and owners remain unknown. Restarting the dashboard will leave the observer off.`
        : "Drain retained observations and detach this session's owned programs. Failed cleanup retains the actual attachment state for inspection and retry. The final shutdown tail can remain unknown.",
      confirmLabel: enabled ? "Activate observer" : "Stop observer",
      tone: enabled ? "command" : undefined,
      action: async () => {
        const latest = mutationState.current
        if (!latest.data || latest.disabled || !latest.destructive)
          throw new Error("Inspect a fresh recorder state before changing the observer.")
        if (enabled && !latest.data.settings.enabled)
          throw new Error("Start history recording before activating the observer.")
        setAction("observer")
        setActionError("")
        try {
          await post("/network/flows/observer", { enabled })
          return "reported"
        } catch (err) {
          setActionError(`${errorMessage(err)} Inspect observer state before trying again.`)
          throw err
        } finally {
          read.refresh()
          setAction(null)
        }
      },
    }))
  }
  const changeRecording = async () => {
    if (!data || disabled || (data.settings.enabled && observerRetained)) return
    setAction("recording")
    setActionError("")
    try {
      await post<FlowSettings>("/network/flows/recording", { enabled: !data.settings.enabled })
      read.refresh()
    } catch (err) {
      setActionError(`${errorMessage(err)} Inspect recorder state before trying again.`)
      read.refresh()
    } finally {
      setAction(null)
    }
  }
  const exportRows = async () => {
    setAction("export")
    setActionError("")
    try {
      const artifact = await get<FlowReport>("/network/flows/export", query)
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(artifact)], { type: "application/json" }),
      )
      const link = document.createElement("a")
      link.href = url
      link.download = `socket-observations-${filters.day}.json`
      link.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      setAction(null)
    }
  }
  const reviewPolicy = (edits: FlowPolicyEdits) => {
    if (!data) return
    // One dialog at a time: the sheet keeps what was typed and gives way to the review.
    setPolicyOpen(false)
    confirm((now = data) => {
      const { intervalSeconds, retentionDays } = withEdits(now.settings, edits)
      return {
        title: "Change socket recording policy",
        description: `Sample every ${intervalSeconds} seconds and retain up to ${retentionDays} days. Expired and over-cap observations are erased immediately. Changing the interval resets the byte baseline; shorter intervals still miss short-lived sockets.`,
        confirmLabel: "Save policy",
        action: async () => {
          await put("/network/flows/policy", withEdits((await read.fresh()).settings, edits))
        },
        onDone: () => {
          setPolicyEdit((n) => n + 1)
          read.refresh()
        },
      }
    })
  }
  const erase = () =>
    confirm({
      title: "Erase socket history",
      description:
        "Stop any attached kernel observer, then delete all retained socket observations and coverage hours. Ordinary history keeps its current on/off setting and starts a fresh byte baseline.",
      confirmLabel: "Erase history",
      action: async () => {
        await del("/network/flows/history")
      },
      onDone: read.refresh,
    })

  const recordingVerb = data && (
    <Button
      size="sm"
      variant={data.settings.enabled ? "outline" : "default"}
      pending={action === "recording"}
      disabled={disabled || (data.settings.enabled && observerRetained)}
      onClick={changeRecording}
    >
      {data.settings.enabled ? <Stop className="size-3.5" /> : <Play className="size-3.5" />}
      {data.settings.enabled ? "Stop recording" : "Start recording"}
    </Button>
  )
  const menu: Verb[] = [
    { key: "inspect", label: "Inspect again", icon: RefreshClockwise, run: read.refresh },
    ...(destructive
      ? [
          {
            key: "policy",
            label: "Sample interval and retention",
            icon: SettingsSliders,
            disabled: !data,
            run: () => setPolicyOpen(true),
          },
          {
            key: "erase",
            label: "Erase retained history",
            icon: Trash,
            danger: true,
            disabled,
            run: erase,
          },
        ]
      : []),
  ]

  const kept = (
    <Panel>
      <PanelHeader title={untouched ? "What recording keeps" : "Retained history"} />
      <FlowsKept
        data={data}
        day={filters.day}
        loading={loading}
        showObserver={view !== "observer"}
        onJump={jump}
      />
    </Panel>
  )

  return (
    <Page rise>
      <PageContext eyebrow="Network" title="Socket history" />
      <IdentityHeader
        oneLine
        fallback={ClockRewind}
        title="Socket history"
        label="About socket history"
        state={
          !admin ? undefined : loading ? (
            <IdentityStateLoading />
          ) : !data ? undefined : (
            <Status
              tone={read.error ? "warning" : reading.tone}
              label={read.error ? "Last known recorder state" : reading.label}
            />
          )
        }
        facts={
          <IdentityFacts loading={loading}>
            {!admin ? (
              <span>needs an administrator</span>
            ) : !data ? (
              <span>the recorder could not be read</span>
            ) : (
              <>
                {view === "hours" && !untouched && observer && (
                  <Fact title="Kernel observer · opt-in · payload bytes, when switched on">
                    <button
                      type="button"
                      aria-label={`Go to the kernel observer · ${observer.label}`}
                      aria-describedby="flow-observer-purpose"
                      className="rounded-sm focus-ring hover:text-foreground hover:underline"
                      onClick={() => jump("flow-observer")}
                    >
                      {observer.label}
                    </button>
                    <span className="sr-only" id="flow-observer-purpose">
                      Opt-in payload bytes, when switched on
                    </span>
                  </Fact>
                )}
                <Fact>
                  {data.recordingSince ? (
                    <>
                      recording since <UTCTime value={data.recordingSince} form="short" />
                    </>
                  ) : (
                    "recording has not been enabled"
                  )}
                </Fact>
                <Fact className="numeric">every {data.settings.intervalSeconds}s</Fact>
                <Fact className="numeric">keeps {plural(data.settings.retentionDays, "day")}</Fact>
                <Fact title="Every restart begins a fresh byte baseline">
                  collector started <UTCTime value={data.collectorStartedAt} form="short" />
                </Fact>
                <Fact>
                  read <UTCTime value={data.checkedAt} form="clock" /> UTC
                </Fact>
              </>
            )}
          </IdentityFacts>
        }
        command={admin && data && !untouched ? recordingVerb : undefined}
        menu={admin ? <VerbMenu verbs={menu} label="More recorder actions" /> : undefined}
      />
      {!admin ? (
        <NeedsAdmin
          what="Socket history"
          icon={ClockRewind}
          why="Peer and descriptor-owner history can expose private workload connections."
        />
      ) : !data && read.error ? (
        <ErrorState error={read.error} onRetry={read.refresh} retryable />
      ) : (
        <>
          <StaleNotice
            error={read.error}
            refresh={read.refresh}
            lastSuccess={read.lastSuccess}
            reading="socket history"
          />
          {actionError && (
            <Notice tone="warning" title="Recorder action needs a fresh reading">
              <p>{actionError}</p>
            </Notice>
          )}
          {data?.error && (
            <Notice tone="warning" title="The recorder reported a problem">
              <p>{data.error}</p>
            </Notice>
          )}
          <Tabs pageViews value={view} onValueChange={(next) => show(next as FlowViewKey)}>
            <ViewTabList
              label="Views of socket history"
              views={FLOW_VIEWS.map((key) => ({ key, label: FLOW_VIEW_NAME[key] }))}
              value={view}
            />
            <TabsContent value="hours" className={VIEW}>
              {untouched ? (
                <>
                  {kept}
                  <div
                    data-slot="flow-off"
                    className="mx-auto flex max-w-xl flex-col items-center gap-4 pb-2 text-center"
                  >
                    <p className="text-body text-muted-foreground">
                      Recording has not been enabled, so no contact or bandwidth conclusion can be
                      drawn.
                    </p>
                    {recordingVerb}
                  </div>
                </>
              ) : (
                <>
                  <FlowsTable
                    day={filters.day}
                    coverage={<FlowCoverage data={data} onJump={jump} />}
                    rows={rows}
                    loading={loading}
                    truncated={Boolean(data?.truncated)}
                    draft={draft}
                    onDraft={setDraft}
                    onRead={(next) => {
                      const period = {
                        ...next,
                        address: next.address.trim(),
                        containerId: next.containerId.trim(),
                      }
                      setDraft(period)
                      setFilters(period)
                    }}
                    onExport={exportRows}
                    exporting={action === "export"}
                    disabled={disabled}
                    selected={selected}
                    onSelect={setSelectedKey}
                  />
                  {selected && <FlowRowReading row={selected} />}
                  <FlowsHours day={filters.day} data={data} />
                </>
              )}
            </TabsContent>
            <TabsContent value="observer" className={VIEW}>
              {data ? (
                <KernelObserverPanel
                  observer={data.kernelObserver}
                  settings={data.settings}
                  disabled={disabled}
                  pending={action === "observer"}
                  stale={Boolean(read.error)}
                  canControl={destructive}
                  onReview={reviewObserver}
                />
              ) : (
                <LoadingRows rows={4} />
              )}
              {kept}
            </TabsContent>
            <TabsContent value="sample" className={VIEW}>
              {data ? (
                <>
                  <FlowsSample cycle={data.lastCycle} />
                  <FlowsBoundaries coverage={data.coverage} />
                </>
              ) : (
                <LoadingRows rows={4} />
              )}
              {kept}
            </TabsContent>
          </Tabs>
        </>
      )}
      {data && (
        <FlowPolicySheet
          key={policyEdit}
          open={policyOpen}
          onOpenChange={setPolicyOpen}
          settings={data.settings}
          disabled={disabled}
          onReview={reviewPolicy}
        />
      )}
      {dialog}
    </Page>
  )
}
