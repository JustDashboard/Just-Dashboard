"use client"

import { PageViewsWaiting } from "@/components/page-views"
import { INLINE_LINK } from "@/components/inline-link"
import { useCallback } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { ArrowUpRight, Cpu, Logs } from "@/components/icons"
import { ApiError, get } from "@/lib/api"
import { CopyIdentifier } from "@/components/copy"
import { duration, plural, timestamp } from "@/lib/format"
import type { ProcessRow, ProcessTree } from "@/lib/types"
import { COPY_ID, COPY_TITLE } from "@/components/procs/reading-layout"
import { cn } from "@/lib/utils"
import { useMemoryState } from "@/lib/view-state"
import { useMetrics } from "@/hooks/use-metrics"
import { usePoll } from "@/hooks/use-poll"
import { useConfirm } from "@/components/confirm-dialog"
import { useNow } from "@/hooks/use-now"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { Fact } from "@/components/fact-line"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { VerbMenu, type Verb } from "@/components/verbs"
import {
  ProductGlyph,
  ProductLogo,
  hasProductLogo,
  processProduct,
  unitProduct,
} from "@/components/product-logo"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status, StatusDot } from "@/components/status-dot"
import { ViewTabList, type TabView } from "@/components/tabs"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { useProcessInspect, useProcessReading } from "@/components/procs/process-detail"
import { processHref } from "@/components/procs/process-facts"
import { ProcessOverview } from "@/components/procs/process-overview"
import {
  type DescriptorFilter,
  ProcessControl,
  ProcessEnvironment,
  ProcessFiles,
  ProcessLimits,
  ProcessLogs,
  ProcessNetwork,
  ProcessThreads,
  useOwner,
} from "@/components/procs/process-views"
import { useProcessControl, useProcessVerbs } from "@/components/procs/process-actions"
import {
  managerHref,
  managerName,
  ownerKeepsLogs,
  ownerName,
  processKey,
  processStateTone,
  uncontrollable,
} from "@/components/procs/shared"

const TABS = [
  "overview",
  "threads",
  "files",
  "network",
  "environment",
  "limits",
  "control",
  "logs",
] as const
type Tab = (typeof TABS)[number]

const BACK = { href: "/processes", label: "Processes" }

/**
 * One process, as a place of its own.
 *
 * It was a `SidePanel` over the process table until 0.8.6. Six blocks of
 * readings, a lineage, the counters and a priority stepper in a sheet's
 * width, over a table nobody could read behind it, is a process crammed into
 * a drawer — and everything else the kernel keeps about a process (its
 * threads, descriptors, limits, environment, the signals it handles) had
 * nowhere to go. So a process is a destination with a way back, the way a
 * container is (`docker/container-detail`), on the shared detail frame
 * (`DetailPage`), and its views are the view list under its identity
 * line.
 *
 * The view is remembered, as on every detail page: a reader checking each
 * worker's files opens the next one on its files.
 */
export function ProcessPage() {
  const params = useParams<{ pid: string }>()
  const router = useRouter()
  const pid = params.pid && /^\d+$/.test(params.pid) ? Number(params.pid) : null
  const [tab, setTab] = useDetailTab(TABS, { remember: "processes.process.tab" })
  const open = useCallback((next: number) => router.push(processHref(next, tab)), [router, tab])

  const reading = useProcessReading(pid)
  const { confirm, dialog } = useConfirm()
  const { snapshot } = useMetrics()
  const memTotal = snapshot?.memory?.total ?? 0
  const { row, gone } = reading
  // A filter can contain a private path. Remember it only in this tab's
  // memory, and never give a reused PID the previous process's selection.
  const [files, setFiles] = useMemoryState<DescriptorFilter>(
    `processes.files.${row ? processKey(row) : ""}`,
    {},
  )
  const live = Boolean(row) && !gone
  const inspect = useProcessInspect(row, live)
  // usePoll never lends one resource's answer to another, so a process
  // opened from its parent never shows the previous process’s lineage.
  const tree = usePoll(
    (signal) => get<ProcessTree>(`/processes/${pid}/tree`, undefined, signal),
    6000,
    [pid],
    { enabled: pid !== null && live },
  )
  const { owner, pending: ownerPending, refresh: refreshOwner } = useOwner(row)
  const refreshInspect = inspect.refresh
  const refreshTree = tree.refresh
  const refreshReading = reading.refresh
  const changed = useCallback(() => {
    refreshReading()
    refreshInspect()
    refreshTree()
    refreshOwner()
  }, [refreshReading, refreshInspect, refreshTree, refreshOwner])
  const control = useProcessControl(changed)
  const children = tree.data?.children.length ?? row?.children ?? 0
  const busy = row ? control.pending[processKey(row)] : undefined
  const missing = pid === null || (!row && reading.error)

  const unavailable =
    !inspect.data && gone ? (
      <EmptyNote>This process ended before its details could be read.</EmptyNote>
    ) : inspect.error ? (
      <ErrorState error={inspect.error} what="the process details" onRetry={refreshInspect} />
    ) : undefined

  const views: TabView<Tab>[] = row
    ? [
        { key: "overview", label: "Overview" },
        { key: "threads", label: "Threads", count: inspect.data?.threadsTotal ?? row.threads },
        { key: "files", label: "Files", count: inspect.data?.files.total ?? row.fileDescriptors },
        {
          key: "network",
          label: "Network",
          count:
            (row.listening?.length ?? 0) + (inspect.data?.connectionsTotal ?? row.connections ?? 0),
        },
        { key: "environment", label: "Environment", count: inspect.data?.environment.length },
        { key: "limits", label: "Limits and privileges" },
        { key: "control", label: "Control" },
        // From the row alone, so the view and the line's Logs command are
        // there from the first read, not once a PM2 app's read lands.
        ...(ownerKeepsLogs(row) ? [{ key: "logs" as const, label: "Logs" }] : []),
      ]
    : []
  const shown = views.some((view) => view.key === tab) ? tab : "overview"

  return (
    <DetailPage
      name="Process"
      stateKey={`process.page.${pid}.${shown}`}
      rememberScroll
      refresh={changed}
      back={BACK}
      title={missing ? "Process" : (row?.name ?? `Process ${pid}`)}
      identity={
        missing ? undefined : row ? (
          <ProcessIdentity
            process={row}
            gone={gone}
            busy={busy}
            waitChannel={inspect.data?.waitChannel}
            childCount={children}
            confirm={confirm}
            signal={control.signal}
            onOpen={open}
            onLogs={views.some((view) => view.key === "logs") ? () => setTab("logs") : undefined}
            logsOpen={shown === "logs"}
          />
        ) : (
          // The line's final shape while the process is read, its verbs'
          // place held, so nothing under it moves when it lands (D11).
          <IdentityHeader
            loading
            className="border-b-0 pb-0"
            title={<TextShimmer>{`Reading PID ${pid}…`}</TextShimmer>}
            state
            command
            menu={false}
          />
        )
      }
    >
      {missing ? (
        reading.error && !(reading.error instanceof ApiError && reading.error.status === 404) ? (
          <ErrorState error={reading.error} />
        ) : (
          <EmptyState
            icon={Cpu}
            title={
              pid === null ? "That is not a process ID" : `No process with PID ${pid} is running`
            }
            description="Short-lived processes can exit between being listed and being opened. Pick another from the list."
            action={
              <Link href="/processes" className="text-body font-medium text-brand hover:underline">
                Back to the processes
              </Link>
            }
          />
        )
      ) : !row ? (
        <PageViewsWaiting>
          <LoadingRows />
        </PageViewsWaiting>
      ) : (
        <Tabs pageViews key={pid} value={shown} onValueChange={setTab}>
          <ViewTabList label={`Views of ${row.name}`} views={views} value={shown} />

          <TabsContent value="overview">
            <ProcessOverview
              process={row}
              gone={gone}
              inspect={inspect.data}
              tree={tree.data}
              memTotal={memTotal}
              onOpen={open}
              onTab={setTab}
              onDeletedFiles={() => {
                setFiles({ kind: "deleted" })
                setTab("files")
              }}
            />
          </TabsContent>
          <TabsContent value="threads" className="flex flex-col">
            {shown === "threads" && (unavailable ?? <ProcessThreads inspect={inspect.data} />)}
          </TabsContent>
          <TabsContent value="files">
            {shown === "files" &&
              (unavailable ?? (
                <ProcessFiles inspect={inspect.data} filter={files} onFilter={setFiles} />
              ))}
          </TabsContent>
          <TabsContent value="network">
            {shown === "network" && (
              <ProcessNetwork row={row} inspect={inspect.data} unavailable={unavailable} />
            )}
          </TabsContent>
          <TabsContent value="environment" className="flex flex-col">
            {shown === "environment" &&
              (unavailable ?? <ProcessEnvironment inspect={inspect.data} />)}
          </TabsContent>
          <TabsContent value="limits">
            {shown === "limits" &&
              (unavailable ?? <ProcessLimits row={row} inspect={inspect.data} />)}
          </TabsContent>
          <TabsContent value="control">
            {shown === "control" && (
              <ProcessControl
                row={row}
                gone={gone}
                inspect={inspect.data}
                childCount={children}
                owner={owner}
                confirm={confirm}
                signal={control.signal}
                pending={busy}
                onChanged={changed}
              />
            )}
          </TabsContent>
          <TabsContent value="logs" className="flex flex-col">
            {shown === "logs" && <ProcessLogs row={row} owner={owner} pending={ownerPending} />}
          </TabsContent>
        </Tabs>
      )}
      {live && dialog}
    </DetailPage>
  )
}

/**
 * The line the page opens on, the one every destination in the product opens
 * on (`IdentityHeader`): the process as the product it is with its state in
 * the tile's corner, its name and PID, its state beside them, and after them
 * the facts a process is opened to check — who runs it, what supervises it
 * (with that supervisor's own mark, a link to its page), how long it has been
 * up, ticking, and its parent. A process nothing supervises leads the facts,
 * because that is the one a reader acts on. Its verbs are the line's own:
 * its logs as the command, where its owner keeps any (a zombie's parent, its
 * remedy, before them), and every signal behind `⋯`, Terminate and Kill last
 * in the destructive ink. No destructive verb takes the command: with no
 * logs and no parent to open, the line has only its menu. A process that has
 * gone has none.
 */
function ProcessIdentity({
  process: row,
  gone,
  busy,
  waitChannel,
  childCount,
  confirm,
  signal,
  onOpen,
  onLogs,
  logsOpen,
}: {
  process: ProcessRow
  gone?: string
  busy?: string
  waitChannel?: string
  childCount: number
  confirm: Parameters<typeof useProcessVerbs>[0]["confirm"]
  signal: Parameters<typeof useProcessVerbs>[0]["signal"]
  onOpen: (pid: number) => void
  /** Opens the Logs view; absent when the process's owner keeps none. */
  onLogs?: () => void
  /**
   * The Logs view is the one open: the command stays, so the line holds
   * still, but it has nothing to do there and says so by being off.
   */
  logsOpen?: boolean
}) {
  const now = useNow(1000, !gone)
  const signals = useProcessVerbs({ process: row, confirm, signal, onOpen, children: childCount })
  const parent = signals.find((verb) => verb.inline)
  const logs: Verb | undefined = onLogs && {
    key: "logs",
    label: "Open logs",
    short: "Logs",
    icon: Logs,
    inline: true,
    disabled: logsOpen,
    run: onLogs,
  }
  const verbs = [
    ...(parent ? [parent] : []),
    ...(logs ? [logs] : []),
    ...signals.filter((verb) => verb !== parent),
  ]
  const kind = uncontrollable(row)
  const started = new Date(row.createTime).getTime()
  const up = duration(Math.max(0, (now - started) / 1000))
  const owner = managerHref(row)
  const ownerProduct =
    row.manager === "systemd"
      ? (unitProduct(row.managerName ?? "") ?? "systemd")
      : row.manager === "pm2"
        ? "pm2"
        : row.manager === "container"
          ? (processProduct(row.managerLabel ?? "") ?? "docker")
          : undefined
  const product = processProduct(row.name)
  const state = gone ? "stopped" : processStateTone(row.state)
  const unmanaged = row.manager === "unmanaged"
  const supervisor = owner ? (
    <Fact>
      <Link
        href={owner}
        className="inline-flex min-w-0 items-center gap-1.5 rounded-sm text-foreground focus-ring hover:underline"
      >
        {ownerProduct && hasProductLogo(ownerProduct) && <ProductGlyph id={ownerProduct} />}
        <span className="truncate">
          {managerName(row.manager)} · {ownerName(row)}
        </span>
        <ArrowUpRight aria-hidden className="size-3 shrink-0" />
      </Link>
    </Fact>
  ) : (
    <Fact className={cn(unmanaged && "text-warning")}>
      {managerName(row.manager)}
      {row.manager === "session" && row.managerName ? ` · ${row.managerName}` : ""}
    </Fact>
  )
  return (
    <IdentityHeader
      className="animate-rise border-b-0 pb-0"
      logo={
        <span className="relative flex shrink-0">
          <ProductLogo
            id={product ?? (kind === "kernel" ? "linux" : undefined)}
            fallback={Cpu}
            className="size-10 rounded-lg [&_img]:size-6"
          />
          <StatusDot corner="lg" state={state} live={!gone && row.state === "running"} />
        </span>
      }
      title={
        <span className={COPY_TITLE}>
          <span className="truncate">{row.name}</span>
          <CopyIdentifier
            value={String(row.pid)}
            label={`Copy PID ${row.pid}`}
            announce="PID copied"
            reveal
            className={COPY_ID}
          />
        </span>
      }
      state={
        busy ? (
          <span className="inline-flex items-center gap-1.5 text-body font-medium">
            <StatusDot tone="notice" />
            <TextShimmer>{`${busy}…`}</TextShimmer>
          </span>
        ) : (
          <Status state={state} live={!gone && row.state === "running"} label={gone ?? row.state} />
        )
      }
      facts={
        <>
          {unmanaged && supervisor}
          <Fact mono>{row.username || "unknown user"}</Fact>
          {!unmanaged && supervisor}
          <Fact
            className={cn("numeric", !gone && "text-foreground")}
            title={timestamp(row.createTime)}
          >
            {gone || kind === "zombie" ? `started ${up} ago` : `up ${up}`}
          </Fact>
          {row.ppid > 0 && (
            <Fact>
              <button
                type="button"
                className={cn("numeric hit-area hover:text-foreground", INLINE_LINK)}
                onClick={() => onOpen(row.ppid)}
              >
                parent {row.ppid}
              </button>
            </Fact>
          )}
          <Fact className="numeric">{plural(row.threads, "thread")}</Fact>
          {!gone && !kind && waitChannel && row.state !== "running" && (
            <Fact mono>in {waitChannel}</Fact>
          )}
        </>
      }
      {...(gone
        ? { menu: false }
        : parent || logs
          ? IdentityVerbs({ verbs, name: row.name })
          : {
              menu: verbs.length > 0 && (
                <VerbMenu verbs={verbs} label={`More actions for ${row.name}`} />
              ),
            })}
    />
  )
}
