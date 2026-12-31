"use client"

import { PageViewsWaiting } from "@/components/page-views"
import { StaleNotice } from "@/components/stale"
import { Suspense, useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useAuth } from "@/hooks/use-auth"
import { get } from "@/lib/api"
import { currentRow, editCurrent } from "@/lib/current-row"
import type { BGPView, NetworkLink, NetworkRoute, NetworkRouting } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useViewState } from "@/lib/view-state"
import { Page, PageContext } from "@/components/page"
import { ErrorState } from "@/components/state"
import { ViewTabList } from "@/components/tabs"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Skeleton } from "@/components/ui/skeleton"
import { SaveBarProvider } from "@/components/settings/save-bar"

import { RoutingIdentity } from "@/components/network/routing/identity"
import { DecisionMap, DecisionMapWaiting } from "@/components/network/routing/decision"
import { RoutesTable, RulesTable, TableWaiting } from "@/components/network/routing/route-tables"
import { AddRoute, AddRule, EditRoute } from "@/components/network/routing/add-route"
import { RouteHistoryPanel } from "@/components/network/routing/route-history"
import { addressFamily, type RouteFamily } from "@/components/network/routing/decision-reading"
import { parseTarget, targetMatches } from "@/components/network/routing/route-reading"
import { useRouteLookup, type RouteQuestion } from "@/components/network/routing/route-lookup"
import { ForwardingSettings } from "@/components/network/routing/forwarding"
import { BGPPanel } from "@/components/network/routing/bgp"

const VIEWS = [
  { key: "overview", label: "Overview" },
  { key: "history", label: "History" },
  { key: "bgp", label: "BGP" },
  { key: "forwarding", label: "Forwarding" },
] as const
type View = (typeof VIEWS)[number]["key"]

/** What the page drew last time, so its first paint is the size of its next one. */
type Shape = { routes: number; allRules: number }
const FIRST_SHAPE: Shape = { routes: 8, allRules: 5 }

/**
 * Where a packet goes, and why.
 *
 * The page opens on what it is about — the default way out, how much there
 * is to read, whether the server routes for others — with Add route as its
 * command. The browser's reply path sits above the routes. Asking about a
 * destination narrows the routes and history, and marks the answering rule
 * in the ordered policy table where the dashboard's own rules can be changed.
 *
 * What is looked at less is a view each, named in the address (`?tab=`):
 * what the route observer saw change, BGP where FRR runs, and forwarding,
 * which is a setting and is saved from the page's bar.
 *
 * Another page can open the route form with a device already chosen
 * (`?route=new&device=dummy0`): a dummy's readiness hands off "route a
 * destination into it" this way.
 */
export default function NetworkRoutingPage() {
  return (
    // The view and the handoff live in the query string, which the App Router
    // only hands out inside a Suspense boundary. What stands there meanwhile
    // is the page's own first paint, so the page does not change shape when
    // the address arrives.
    <Suspense fallback={<Waiting />}>
      <Routing />
    </Suspense>
  )
}

const OVERVIEW = "flex min-w-0 flex-col gap-6 md:gap-8"

/** The first view before the first read: the decision and both tables at the size they had last. */
function OverviewWaiting({ shape }: { shape: Shape }) {
  return (
    <>
      <DecisionMapWaiting />
      <TableWaiting kind="routes" rows={shape.routes} />
      <TableWaiting kind="rules" rows={shape.allRules} />
    </>
  )
}

function Waiting() {
  return (
    <Page>
      <PageContext title="Routing" />
      <RoutingIdentity onRefresh={() => {}} />
      <PageViewsWaiting>
        <div className={OVERVIEW}>
          <OverviewWaiting shape={FIRST_SHAPE} />
        </div>
      </PageViewsWaiting>
    </Page>
  )
}

function Routing() {
  const { can } = useAuth()
  const params = useSearchParams()
  const admin = can("system.admin")
  const requested = params.get("tab")
  const [view, setView] = useState<View>(() =>
    VIEWS.some((v) => v.key === requested) ? (requested as View) : "overview",
  )
  const open = useCallback((next: string) => {
    setView(next as View)
    // Replaced rather than pushed: a view is not a place Back should step through.
    const url = new URL(window.location.href)
    if (next === "overview") url.searchParams.delete("tab")
    else url.searchParams.set("tab", next)
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  }, [])

  const routing = usePoll<NetworkRouting>(
    (signal) => get("/network/routing", undefined, signal),
    15_000,
  )
  // The forms' device pickers: nothing an account without the forms needs.
  const links = usePoll<NetworkLink[]>(
    (signal) => get("/network/links", undefined, signal),
    30_000,
    [],
    { enabled: admin },
  )
  const bgp = usePoll<BGPView>((signal) => get("/network/bgp", undefined, signal), 30_000, [], {
    enabled: view === "bgp",
  })

  const [adding, setAdding] = useState<"route" | "rule" | undefined>(() =>
    params.get("route") === "new" ? "route" : undefined,
  )
  const [handoffDevice] = useState(() => params.get("device") ?? undefined)
  useEffect(() => {
    if (params.get("route") === null && params.get("device") === null) return
    const url = new URL(window.location.href)
    url.searchParams.delete("route")
    url.searchParams.delete("device")
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  }, [params])
  const [editing, setEditing] = useState<{ route: NetworkRoute; tableId: number }>()

  const [question, setQuestion] = useState<RouteQuestion>({ target: "", source: "", mark: "" })
  const lookup = useRouteLookup(question)
  const asked = question.target.trim()
  const parsedTarget = useMemo(() => parseTarget(asked), [asked])
  const data = routing.data
  // A family chosen by hand holds until the question changes.
  const [picked, setPicked] = useState<{ family: RouteFamily; asked: string }>()
  const family =
    picked?.asked === asked
      ? picked.family
      : (parsedTarget?.family ?? addressFamily(data?.clientPath.address ?? ""))
  const matches = useMemo(
    () => (data && parsedTarget ? targetMatches(data.tables, parsedTarget) : undefined),
    [data, parsedTarget],
  )
  const target = matches && {
    text: asked,
    matches,
    answered: lookup.state === "answer" ? lookup.result.table : undefined,
  }

  const [shape, remember] = useViewState<Shape>("network.routing.shape", FIRST_SHAPE)
  useEffect(() => {
    if (!data) return
    const next: Shape = {
      routes: data.tables.reduce((n, table) => n + table.routes.length, 0),
      allRules: data.rules.length,
    }
    if (next.routes !== shape.routes || next.allRules !== shape.allRules) remember(next)
  }, [data, shape, remember])

  const failed = !data && routing.error
  return (
    <SaveBarProvider guard="page">
      <Page rise>
        <PageContext title="Routing" />
        <RoutingIdentity
          routing={data}
          failed={Boolean(failed)}
          onAddRoute={admin ? () => setAdding("route") : undefined}
          onAddRule={admin ? () => setAdding("rule") : undefined}
          onRefresh={routing.refresh}
        />
        {data && (
          <StaleNotice
            reading="network state"
            error={routing.error}
            refresh={routing.refresh}
            lastSuccess={routing.lastSuccess}
          />
        )}

        <Tabs pageViews value={view} onValueChange={open}>
          <ViewTabList label="Views of routing" views={[...VIEWS]} value={view} />

          <TabsContent value="overview" className={OVERVIEW}>
            {failed ? (
              <ErrorState error={routing.error!} onRetry={routing.refresh} retryable />
            ) : !data ? (
              <OverviewWaiting shape={shape} />
            ) : (
              <>
                <DecisionMap
                  routing={data}
                  family={family}
                  onFamily={(family) => setPicked({ family, asked })}
                  question={question}
                  onQuestion={setQuestion}
                  lookup={lookup}
                />
                <RoutesTable
                  tables={data.tables}
                  hiddenLocal={data.hiddenLocal}
                  target={target}
                  onChanged={routing.refresh}
                  onEdit={(route, tableId) =>
                    void editCurrent(
                      currentRow(
                        routing,
                        (answer) => answer.tables.find(({ id }) => id === tableId)?.routes,
                      ),
                      route,
                      (now) => setEditing({ route: now, tableId }),
                    )
                  }
                />
                <RulesTable
                  routing={data}
                  family={family}
                  asked={asked}
                  answered={
                    lookup.state === "answer" && lookup.result.family === family
                      ? lookup.result.table
                      : undefined
                  }
                  onChanged={routing.refresh}
                  onAdd={admin ? () => setAdding("rule") : undefined}
                />
              </>
            )}
          </TabsContent>

          <TabsContent value="history" className="min-w-0">
            {view === "history" && (
              <RouteHistoryPanel
                target={parsedTarget ? asked : undefined}
                onClearTarget={() => setQuestion((held) => ({ ...held, target: "" }))}
              />
            )}
          </TabsContent>

          <TabsContent value="bgp" className="min-w-0">
            {view === "bgp" && <BGPPanel read={bgp} />}
          </TabsContent>

          {/* Kept mounted: a switch changed and not yet saved stays on the
              page's bar while another view is read. */}
          <TabsContent
            value="forwarding"
            forceMount
            className="min-w-0 data-[state=inactive]:hidden"
          >
            <div className="settings-column pb-(--form-foot)">
              {failed ? (
                view === "forwarding" && (
                  <ErrorState error={routing.error!} onRetry={routing.refresh} retryable />
                )
              ) : !data ? (
                <div aria-busy className="space-y-4">
                  <Skeleton className="h-5 w-28" />
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : (
                <ForwardingSettings forwarding={data.forwarding} onChanged={routing.refresh} />
              )}
            </div>
          </TabsContent>
        </Tabs>

        {data && (
          <>
            <AddRoute
              open={admin && adding === "route"}
              onOpenChange={(next) => !next && setAdding(undefined)}
              routing={data}
              links={links.data ?? []}
              onAdded={routing.refresh}
              initialDevice={handoffDevice}
            />
            {editing && (
              <EditRoute
                open={admin}
                onOpenChange={(next) => !next && setEditing(undefined)}
                route={editing.route}
                tableId={editing.tableId}
                routing={data}
                links={links.data ?? []}
                onDone={routing.refresh}
              />
            )}
            <AddRule
              open={admin && adding === "rule"}
              onOpenChange={(next) => !next && setAdding(undefined)}
              routing={data}
              links={links.data ?? []}
              onAdded={routing.refresh}
            />
          </>
        )}
      </Page>
    </SaveBarProvider>
  )
}
