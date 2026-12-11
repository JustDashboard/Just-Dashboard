"use client"

import { useBelow } from "@/lib/breakpoints"
import { plural } from "@/lib/format"
import { REQUEST_RANGES } from "@/lib/requests"
import type { RequestEntry, SiteTrafficReading } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useSessionState } from "@/lib/view-state"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import {
  EMPTY_REQUEST_QUERY,
  RequestsWorkspace,
  type RequestQuery,
} from "@/components/deploy/requests-workspace"
import { ChartActivity, Warning } from "@/components/icons"
import { LoadingRows } from "@/components/loading"
import { SourceCard } from "@/components/logs/embedded-log"
import { kindViews } from "@/components/logs/kind-views"
import { ServiceLogs } from "@/components/logs/service-logs"
import { Pane, Panel, PanelBody, PanelHeader } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { Segments } from "@/components/segments"
import { ErrorState } from "@/components/state"
import { ViewTabs } from "@/components/tabs"
import { TabsContent } from "@/components/ui/tabs"
import { useEngineLogSources } from "@/components/proxy/engine-log"
import { edgeLogViews, type EdgeLogView } from "@/components/proxy/overview-logs-model"
import type { ProxyStatus } from "@/components/proxy/proxy-context"
import {
  ERROR_WINDOWS,
  ErrorLog,
  actionableCount,
  errorWindow,
  useErrorReport,
} from "@/components/proxy/site-errors"

const VIEW_LABEL: Record<EdgeLogView, string> = {
  requests: "Requests",
  errors: "Errors",
  files: "Log files",
}

/**
 * The pane's height, the window's less the page's chrome, as a site's own
 * log pane is sized (`SiteLogs`): the same views read the same way on both.
 * A floor under it for a short window.
 */
const PANE_SIZE = "h-[max(40rem,calc(100dvh-6rem))]"

/** A view under the strip: the rest of the pane, its own scroller inside it. */
const VIEW_BOX = "flex min-h-0 flex-1 flex-col"

/**
 * What came through the proxy and what went wrong, at the foot of the page
 * about it, in the pane a site's own page reads its logs in.
 *
 * **Requests** is every site's request record read as one: the newest
 * requests through the whole edge, each row naming its site, with the
 * filters a single site's record takes. **Errors** is every error log nginx
 * writes, grouped by what went wrong and explained, each failure naming its
 * site, counted on its tab. **Log files** is the engine's own files, the
 * unit's journal and the ingress container's output, live and back through
 * History.
 *
 * It was the engine's log files alone, opened on nginx's main `error.log`.
 * Every route a deployment writes names its own two logs, so on a host of
 * those the main files are empty and the pane said "Nothing new yet" about a
 * proxy answering thousands of requests an hour: the operator saw a box of
 * no logs nobody would use (11 Dec 2026). The questions asked here are what
 * is being requested and what is failing, which are the first two views; the
 * raw files stay for the reader who wants a line as it was written.
 *
 * On a phone it is not a console (D12): each view is a card that opens the
 * page that reads it.
 */
export function OverviewLogs({
  status,
  labelOf,
  traffic,
}: {
  status: ProxyStatus
  /** The name a site's visitors type, which a row and a failure say in place of its file's. */
  labelOf: (site: string) => string
  /** Each site's last hour, for the phone's card. */
  traffic?: SiteTrafficReading[]
}) {
  const phone = useBelow("md")
  const sources = useEngineLogSources(status)
  const views = edgeLogViews(status, sources)
  const [stored, setView] = useSessionState<EdgeLogView>("proxy.overview.logs.view", "requests")
  const view = views.includes(stored) ? stored : views[0]
  const [query, setQuery] = useSessionState<RequestQuery>(
    "proxy.overview.requests",
    EMPTY_REQUEST_QUERY,
  )
  const [storedRange, setRange] = useSessionState<string>("proxy.overview.errors.range", "24h")
  const range = errorWindow(storedRange, "24h")
  const errors = useErrorReport(undefined, range, views.includes("errors"))
  const failures = actionableCount(errors.error ? undefined : errors.data)
  const window = REQUEST_RANGES.find((r) => r.id === range)?.label.toLowerCase() ?? "window"

  const ready = sources !== undefined
  if (ready && views.length === 0) return null
  return (
    <Panel plain aria-label="Logs">
      <PanelHeader title="Logs" />
      <PanelBody flush className="pt-3">
        {!ready ? (
          <>
            <LoadingRows rows={6} hold className={cn("max-md:hidden", PANE_SIZE)} />
            <ChoiceListSkeleton rows={2} lines={2} className="md:hidden" />
          </>
        ) : phone ? (
          <ChoiceList aria-label="Logs">
            {views.includes("requests") && (
              <ChoiceRow
                arrow={false}
                leading={<ProductLogo size="sm" fallback={ChartActivity} />}
                title="Requests"
                verb="Open Traffic"
                description={hourWords(traffic)}
                href="/proxy/traffic"
              />
            )}
            {views.includes("errors") && (
              <ChoiceRow
                arrow={false}
                leading={<ProductLogo size="sm" fallback={Warning} />}
                title="Errors"
                verb="Open the error logs"
                description={
                  failures === undefined
                    ? "Every error log nginx writes"
                    : failures === 0
                      ? `None in the ${window}`
                      : `${failures.toLocaleString()} in the ${window}`
                }
                href="/proxy/traffic?tab=errors"
              />
            )}
            {sources.map((source) => (
              <SourceCard key={source.id} source={source} fallback="Log" arrow={false} />
            ))}
          </ChoiceList>
        ) : (
          <Pane className={PANE_SIZE}>
            <ViewTabs
              label="Log views"
              size="sm"
              className="px-2"
              rootClassName="min-h-0 flex-1"
              value={view}
              onValueChange={setView}
              views={views.map((id) => ({
                key: id,
                label: VIEW_LABEL[id],
                // The number the Errors view's findings add up to, so the
                // tab and the rows under it agree; its room is held, so Log
                // files does not move when the count lands.
                ...(id === "errors" ? { count: failures, countRoom: 3 as const } : {}),
              }))}
            >
              <TabsContent value="requests" className={VIEW_BOX}>
                <RequestsWorkspace
                  base="/proxy"
                  merged
                  originOf={(entry: RequestEntry) => (entry.site ? labelOf(entry.site) : undefined)}
                  subject="every site"
                  emptyTitle="No request record yet"
                  view="requests"
                  query={query}
                  onQueryChange={setQuery}
                  markers={[]}
                />
              </TabsContent>
              <TabsContent value="errors" className={VIEW_BOX}>
                <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline px-3 py-1.5">
                  <p className="min-w-0 truncate text-hint text-muted-foreground">
                    Every error log nginx writes, grouped by what went wrong
                  </p>
                  <Segments
                    label="Error log window"
                    value={range}
                    options={ERROR_WINDOWS}
                    onChange={setRange}
                  />
                </div>
                <div className="min-h-0 flex-1 overflow-auto p-4">
                  {errors.error ? (
                    <ErrorState error={errors.error} onRetry={errors.refresh} />
                  ) : !errors.data ? (
                    <LoadingRows rows={4} />
                  ) : (
                    <ErrorLog report={errors.data} labelOf={labelOf} />
                  )}
                </div>
              </TabsContent>
              <TabsContent value="files" className={VIEW_BOX}>
                <ServiceLogs
                  sources={sources}
                  views={kindViews}
                  storageKey="proxy.engine"
                  modes={["live", "search"]}
                  pickerLabel="Engine log"
                  flush
                  className="min-h-0 flex-1"
                />
              </TabsContent>
            </ViewTabs>
          </Pane>
        )}
      </PanelBody>
    </Panel>
  )
}

/** The hour across every site that keeps a record, for the phone's Requests card. */
function hourWords(traffic: SiteTrafficReading[] | undefined): string {
  const read = (traffic ?? []).filter((site) => site.status === "available")
  if (read.length === 0) return "Every site's requests, by site"
  const total = read.reduce((sum, site) => sum + site.requests, 0)
  return `${total.toLocaleString()} this hour across ${plural(read.length, "site")}`
}
