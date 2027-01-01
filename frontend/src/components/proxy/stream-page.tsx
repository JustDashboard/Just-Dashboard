"use client"

import { TextLink } from "@/components/inline-link"
import { PageViewsWaiting } from "@/components/page-views"
import { useCallback, useMemo, useState } from "react"
import Link from "@/components/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { Connection, Warning } from "@/components/icons"
import { errorMessage, get } from "@/lib/api"
import { currentRow } from "@/lib/current-row"
import { Answered } from "@/components/answered"
import { forgetSessionState, useSessionState } from "@/lib/view-state"
import type {
  StreamEntry,
  StreamResult,
  StreamSessions,
  StreamSpec,
  StreamStatus,
  StreamTraffic,
  StreamWindow,
} from "@/lib/types"
import {
  duplicateSpec,
  listenFamily,
  listenLabel,
  saveBlocked,
  stateLabel,
  stateStatus,
  streamEngineReading,
  streamsLive,
} from "@/lib/streams"
import { cn } from "@/lib/utils"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { Fact } from "@/components/fact-line"
import { Bone } from "@/components/bone"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { ProductLogo, portProduct } from "@/components/product-logo"
import { EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Status, StatusDot, type DotTone } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Skeleton } from "@/components/ui/skeleton"
import { VerbMenu } from "@/components/verbs"
import { Segments } from "@/components/segments"
import { ConfigEditor } from "@/components/proxy/config-editor"
import { useProxyRead } from "@/components/proxy/proxy-context"
import { sitePath } from "@/components/proxy/site-verbs"
import { StreamForm, StreamSettings } from "@/components/proxy/stream-form"
import {
  STREAM_TABS,
  restrictionWords,
  streamHref,
  streamTab,
  streamTraits,
  upstreamsOf,
  type StreamTab,
} from "@/components/proxy/stream-facts"
import {
  LogState,
  StreamClients,
  StreamConnections,
  StreamReadings,
  StreamTimeline,
  WINDOWS,
  windowRead,
} from "@/components/proxy/stream-traffic"
import { TestResults, useStreamVerbs } from "@/components/proxy/stream-verbs"
import { decodeSegment } from "@/lib/route-params"

const BACK = { href: "/proxy/streams", label: "Streams" }

const TAB_LABEL: Record<StreamTab, string> = {
  overview: "Overview",
  clients: "Clients",
  connections: "Connected now",
  settings: "Settings",
}

function dotTone(stream: StreamEntry): DotTone {
  const status = stateStatus(stream)
  if (status.tone) return status.tone
  return status.verdict === "ok" ? "running" : status.verdict === "critical" ? "danger" : "warning"
}

/**
 * One stream, as a place of its own.
 *
 * It was two sheets over the Streams list until 0.8.7: the edit form, and a
 * traffic sheet with two rows of tiles. A stream is now a destination with a
 * way back, the way a site, a process and a unit are: the identity line —
 * the port as the service its number is, its name, what kind of forward it
 * is, where it goes and who may reach it, its state at the end — and its
 * verbs above it; then its views as the view list, with the view in
 * the address (`?tab=`). The Overview says what it carried as reading lines,
 * and last whether nginx reads it and from which file (the forward, port
 * through nginx to the servers behind it, was a wiring picture over them
 * until 0.9.22, #721; the line says where it goes); Clients ranks who
 * connected, with the rule that turns one away a press from it; Connected
 * now lists the TCP sockets nginx holds; Settings is the form, as a settings
 * column with one floating save bar.
 */
export function StreamPage() {
  const params = useParams<{ name: string }>()
  const search = useSearchParams()
  const name = decodeSegment(params.name)
  const { can } = useAuth()
  const admin = can("system.admin")
  // The view is kept in the address and remembered for the visit, as a
  // site's, a port's and a certificate's are. Settings is never what a stream
  // opens on unasked, as a site's is not: a form is gone to on purpose, not
  // walked through or remembered into.
  const [chosen, choose] = useDetailTab(STREAM_TABS, { remember: "proxy.stream.tab" })
  const asked: StreamTab =
    chosen === "settings" && search.get("tab") !== "settings" ? "overview" : chosen
  // Settings is the form, which only an administrator can use.
  const tab: StreamTab = asked === "settings" && !admin ? "overview" : asked
  const setTab = useCallback((next: string) => choose(streamTab(next)), [choose])

  const streams = useProxyRead("streams")
  return (
    <StreamMain
      key={name}
      name={name}
      admin={admin}
      status={streams.data}
      read={streams}
      error={streams.error}
      refresh={streams.refresh}
      tab={tab}
      setTab={setTab}
    />
  )
}

function StreamMain({
  name,
  admin,
  status,
  read,
  error,
  refresh,
  tab,
  setTab,
}: {
  name: string
  admin: boolean
  status: StreamStatus | undefined
  read: PollState<StreamStatus>
  error: Error | undefined
  refresh: () => void
  tab: StreamTab
  setTab: (tab: string) => void
}) {
  const router = useRouter()
  const { confirm, dialog } = useConfirm(read)
  const stream = useMemo(
    () => [...(status?.streams ?? []), ...(status?.paused ?? [])].find((s) => s.name === name),
    [status, name],
  )
  const [raw, setRaw] = useState(false)
  const [form, setForm] = useState<{ open: boolean; session: number; draft: StreamSpec | null }>({
    open: false,
    session: 0,
    draft: null,
  })
  const [span, setSpan] = useSessionState<StreamWindow>("proxy.stream.window", "1h")
  const reading: unknown = error ?? status
  const [checkingFrom, setCheckingFrom] = useState<unknown>(undefined)
  const checking = checkingFrom !== undefined && checkingFrom === reading
  const live = status ? streamsLive(status) : false

  const readable = Boolean(stream && !stream.error)
  const traffic = usePoll<StreamTraffic>(
    (signal) => get(`/proxy/streams/${encodeURIComponent(name)}/traffic`, { window: span }, signal),
    60_000,
    [name, span],
    { enabled: readable && (tab === "overview" || tab === "clients") },
  )
  // Sockets change by the second, so the list is asked for often, and only
  // while it is on screen.
  const sessions = usePoll<StreamSessions>(
    (signal) => get(`/proxy/streams/${encodeURIComponent(name)}/sessions`, undefined, signal),
    10_000,
    [name],
    { enabled: readable && tab === "connections" },
  )

  const canCreate = admin && Boolean(status) && !saveBlocked(status!)
  const verbs = useStreamVerbs({
    status,
    admin,
    confirm,
    refresh,
    checking,
    recheck: () => {
      setCheckingFrom(reading)
      refresh()
    },
    onDuplicate: canCreate
      ? (s) => {
          forgetSessionState("proxy.stream.form.new.")
          setForm((f) => ({ open: true, session: f.session + 1, draft: duplicateSpec(s) }))
        }
      : undefined,
    onRaw: () => setRaw(true),
    // The page was the stream's own; once it is gone the list is where to be.
    onDeleted: () => router.push("/proxy/streams"),
  })

  const frame = (
    identity: React.ReactNode,
    body: React.ReactNode,
    title: React.ReactNode = name,
  ) => (
    <DetailPage
      name="Stream"
      stateKey="proxy.stream.page"
      refresh={refresh}
      back={BACK}
      title={title}
      identity={identity}
    >
      {body}
    </DetailPage>
  )

  if (!stream) {
    if (!status) {
      if (error) return frame(undefined, <ErrorState error={error} onRetry={refresh} />)
      // The line has the loaded one's name and a place for its port, its
      // state and its verbs, so it is as tall on a phone as the line it becomes.
      return frame(
        <IdentityHeader
          loading
          fallback={Connection}
          title={
            <span className="inline-flex max-w-full min-w-0 items-baseline gap-2">
              <span className="truncate">{name}</span>
              <Bone className="w-9 shrink-0 text-body" />
            </span>
          }
          facts={<TextShimmer>{`Reading ${name}…`}</TextShimmer>}
          state
          command
          menu={<Skeleton className="size-(--control-compact) rounded-full max-sm:size-8" />}
        />,
        <PageViewsWaiting>
          <LoadingRows />
        </PageViewsWaiting>,
      )
    }
    return frame(
      undefined,
      <EmptyState
        icon={Connection}
        title={`No stream called ${name}`}
        description="It may have been deleted or renamed. The Streams list has every forward on this host."
        action={
          <Button size="sm" variant="outline" asChild>
            <Link href="/proxy/streams">All streams</Link>
          </Button>
        }
      />,
    )
  }

  const { primary, rest } = verbs.pageVerbs(stream)
  const tested = verbs.tests[stream.name]
  const window = windowRead(traffic, name, span)
  const views = STREAM_TABS.filter((key) => key !== "settings" || admin)
  const settingsHref = admin && !stream.paused ? streamHref(name, "settings") : undefined

  const onSaved = (res: StreamResult) => {
    // What was saved is the stream now: the draft goes, and the form is
    // drawn again from the stream once the listing has it.
    forgetSessionState(`proxy.stream.form.${name}.`)
    refresh()
    if (res.name !== name) router.replace(streamHref(res.name, "settings"))
  }

  // The identity line's verbs by the one rule (`IdentityVerbs`): the command
  // first, the rest behind `⋯`; a test's outcome stands before them.
  const lineVerbs = primary
    ? IdentityVerbs({ verbs: [{ ...primary, inline: true }, ...rest], name: stream.name })
    : {
        command: undefined,
        menu: rest.length > 0 && (
          <VerbMenu verbs={rest} label={`More actions for ${stream.name}`} />
        ),
      }

  const windowChoice = (
    <Segments
      label="Window"
      scrollable
      value={span}
      onChange={setSpan}
      options={WINDOWS.map((w) => ({ value: w.value, label: w.label }))}
    />
  )

  return frame(
    <>
      <StreamIdentity
        stream={stream}
        command={
          <>
            {Array.isArray(tested) && <TestResults name={stream.name} results={tested} />}
            {lineVerbs.command}
          </>
        }
        menu={lineVerbs.menu}
      />
      {error && (
        <Notice tone="warning" icon={Warning} title="This is the stream as it was last read">
          <div className="space-y-2">
            <p className="break-words">{errorMessage(error)}</p>
            <Button size="sm" variant="outline" onClick={refresh}>
              Try again
            </Button>
          </div>
        </Notice>
      )}
      <StateNotice stream={stream} />
    </>,
    <>
      <Tabs pageViews value={tab} onValueChange={setTab}>
        <ViewTabList
          label={`Views of ${stream.name}`}
          value={tab}
          views={views.map((key) => ({ key, label: TAB_LABEL[key] }))}
        />

        <TabsContent value="overview">
          {tab === "overview" && readable && (
            <div className="flex min-w-0 flex-col gap-8">
              <Panel aria-label="Session activity">
                <PanelHeader title="Session activity" actions={windowChoice} />
                <PanelBody flush className="space-y-4">
                  {window && <LogState traffic={window} settingsHref={settingsHref} />}
                  {traffic.error && !window && (
                    <ErrorState error={traffic.error} onRetry={traffic.refresh} />
                  )}
                  <StreamReadings
                    name={name}
                    traffic={window}
                    span={span}
                    error={traffic.error}
                    engine={{ ...streamEngineReading(status!, stream), path: stream.path }}
                  />
                </PanelBody>
              </Panel>
              <StreamTimeline traffic={window} />
            </div>
          )}
        </TabsContent>
        <TabsContent value="clients">
          {tab === "clients" && readable && (
            <Panel aria-label="Busiest clients">
              <PanelHeader
                title="Busiest clients"
                count={window?.clients.length}
                actions={windowChoice}
              />
              <PanelBody flush className="space-y-4">
                {window && <LogState traffic={window} settingsHref={settingsHref} />}
                {traffic.error && !window ? (
                  <ErrorState error={traffic.error} onRetry={traffic.refresh} />
                ) : (
                  <StreamClients
                    traffic={window}
                    stream={stream}
                    current={currentRow(
                      read,
                      (answer) => [...answer.streams, ...(answer.paused ?? [])],
                      (one) => one.name,
                    )}
                    admin={admin}
                    live={live}
                    onSaved={() => {
                      refresh()
                      traffic.refresh()
                    }}
                  />
                )}
              </PanelBody>
            </Panel>
          )}
        </TabsContent>
        <TabsContent value="connections">
          {tab === "connections" && readable && <StreamConnections name={name} state={sessions} />}
        </TabsContent>
        {admin && (
          <TabsContent value="settings">
            {tab === "settings" &&
              (stream.paused ? (
                <PausedSettings
                  name={stream.name}
                  resuming={verbs.resuming === stream.name}
                  onResume={() => void verbs.resume(stream)}
                />
              ) : (
                <Answered by={read} boxed>
                  <StreamSettings
                    // Drawn again from the stream whenever the listing changes
                    // it; an edit in progress is kept for the tab, so it
                    // survives that.
                    key={JSON.stringify(stream)}
                    stream={stream}
                    status={status!}
                    onSaved={onSaved}
                    onRaw={() => setRaw(true)}
                  />
                </Answered>
              ))}
          </TabsContent>
        )}
      </Tabs>

      {admin && status && (
        <StreamForm
          key={`dup:${form.session}`}
          open={form.open}
          draft={form.draft}
          status={status}
          onOpenChange={(open) => {
            setForm((f) => ({ ...f, open }))
            if (!open) forgetSessionState("proxy.stream.form.new.")
          }}
          onSaved={(saved) => {
            refresh()
            if (saved) router.push(streamHref(saved))
          }}
        />
      )}
      <ConfigEditor
        open={raw}
        onOpenChange={(open) => !open && setRaw(false)}
        path={stream.path}
        kind="nginx"
        title={`${stream.name}.conf`}
        readOnly={!admin}
        onSaved={refresh}
      />
      {dialog}
    </>,
    stream.name,
  )
}

/**
 * The line the page opens on: the port as the service its number is with its
 * state in the tile's corner, the stream's name and where it listens, then
 * what kind of forward it is, where it goes and who may reach it; its state
 * at the line's end.
 */
function StreamIdentity({
  stream,
  command,
  menu,
}: {
  stream: StreamEntry
  command: React.ReactNode
  menu: React.ReactNode
}) {
  const who = restrictionWords(stream)
  const family = listenFamily(stream.address)
  const reach = (
    <Fact
      priority
      className={cn(
        who.mono && "font-id",
        who.tone === "danger" && "font-medium text-destructive",
        who.tone === "warning" && "text-warning",
      )}
    >
      {stream.open ? who.label : `from ${who.label}`}
    </Fact>
  )
  // Who may reach it wants action when it is open to anyone, so it leads the
  // facts then: a phone's one line of facts never clips it.
  const urgent = who.tone === "danger" || who.tone === "warning"
  return (
    <IdentityHeader
      className="animate-rise"
      label={`About ${stream.name}`}
      slot="host-identity"
      logo={
        <span className="relative flex shrink-0">
          <ProductLogo id={portProduct(stream.listen)} fallback={Connection} />
          <StatusDot corner="lg" tone={dotTone(stream)} live={stream.state === "live"} />
        </span>
      }
      title={
        <span className="inline-flex max-w-full min-w-0 items-baseline gap-2 @max-2xs/identity:flex-wrap @max-2xs/identity:gap-y-0">
          <span className="truncate">{stream.name}</span>
          {!stream.error && (
            <span
              // Set solid: on the body's 20px line the mono face hung a pixel
              // under the name's 24, and the line the page opens on was that
              // much taller than the one it had waited on.
              className="numeric shrink-0 font-id text-body leading-none font-normal text-muted-foreground @max-2xs/identity:max-w-full @max-2xs/identity:wrap-anywhere"
              title={family ? `Every ${family} address` : undefined}
            >
              {listenLabel(stream)}
            </span>
          )}
        </span>
      }
      facts={
        stream.error ? (
          <Fact priority mono>
            {stream.path}
          </Fact>
        ) : (
          <>
            {urgent && reach}
            {/* On a phone the line is where it goes and who may reach it:
                the kind of forward is the page's to say, and a line of
                facts that wraps moved the views under it as it loaded. */}
            {streamTraits(stream).map((fact) => (
              <Fact key={fact} className="max-sm:hidden">
                {fact}
              </Fact>
            ))}
            <Fact mono>→ {upstreamsOf(stream).join(", ")}</Fact>
            {!urgent && reach}
          </>
        )
      }
      state={<Status {...stateStatus(stream)} />}
      command={command}
      menu={menu}
    />
  )
}

/**
 * Why a stream is not simply live, said where the reader can act on it: the
 * backend's sentence, nginx's own words for a bind it logged as failed, and
 * where to go about what holds the port — the site's page, or the list of
 * listening ports. A file that could not be read says why.
 */
function StateNotice({ stream }: { stream: StreamEntry }) {
  if (stream.error) {
    return (
      <Notice tone="danger" icon={Warning} title="This file could not be read">
        <p className="font-mono text-hint wrap-anywhere">{stream.error}</p>
      </Notice>
    )
  }
  if (!stream.stateReason || stream.state === "live" || stream.paused) return null
  const { blocker } = stream
  return (
    <Notice
      tone={stream.state === "not-listening" ? "danger" : "warning"}
      icon={Warning}
      title={stateLabel(stream.state).replace(/^./, (c) => c.toUpperCase())}
    >
      <div className="min-w-0 space-y-1">
        <p className="leading-relaxed break-words">
          {stream.stateReason}{" "}
          {blocker?.kind === "site" && blocker.site ? (
            <TextLink href={sitePath(blocker.site)}>Open the site</TextLink>
          ) : blocker?.kind === "program" ? (
            <TextLink href="/proxy/ports">See who holds it</TextLink>
          ) : blocker?.kind === "stream" && blocker.name ? (
            <TextLink href={streamHref(blocker.name)}>Open {blocker.name}</TextLink>
          ) : null}
        </p>
        {stream.bindError && (
          <p className="font-id text-hint wrap-anywhere text-muted-foreground">
            {stream.bindError}
          </p>
        )}
      </div>
    </Notice>
  )
}

/** Settings for a paused stream: the file is out of nginx's reach, and the form edits it once it is back. */
function PausedSettings({
  name,
  resuming,
  onResume,
}: {
  name: string
  resuming: boolean
  onResume: () => void
}) {
  return (
    <EmptyState
      icon={Connection}
      title={`${name} is paused`}
      description="Its file is kept in paused/, unchanged. Resume it to edit it here."
      action={
        <Button size="sm" onClick={onResume} pending={resuming} disabled={resuming}>
          Resume
        </Button>
      }
    />
  )
}
