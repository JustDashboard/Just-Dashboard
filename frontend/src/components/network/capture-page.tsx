"use client"

import { StaleNotice } from "@/components/stale"
import { Explain } from "@/components/explain"
import { useState } from "react"
import Link from "next/link"
import { useParams, useRouter } from "next/navigation"
import { Crosshair, Download, StopCircle } from "@/components/icons"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { IdentityHeader } from "@/components/identity-header"
import { Bone } from "@/components/bone"
import { Fact } from "@/components/fact-line"

import { Page, PageContext } from "@/components/page"
import { Detail, DetailList } from "@/components/detail-list"
import { CopyValue } from "@/components/copy"
import { Panel, PanelBody, PanelHeader, Well } from "@/components/panel"
import { EmptyState, ErrorState, NeedsAdmin, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { PageViewsWaiting } from "@/components/page-views"
import { Status } from "@/components/status-dot"
import { ViewTabList } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { ApiError, get } from "@/lib/api"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import { captureFinished, captureReading, type CaptureRun } from "@/lib/network/captures"
import { captureFilter, familyWord, startedApart } from "@/lib/network/runs-view"
import type { NetworkLink } from "@/lib/types"
import { CaptureMenu, useCaptureActions, useCaptureLinks } from "./captures"
import { CaptureReadings } from "./capture-readings"
import { interfaceMark, toolGlyph } from "./diagnostic-marks"
import { StateMark } from "@/components/product-logo"

import { runHref } from "./saved-runs"
import { decodeSegment } from "@/lib/route-params"

const TABS = ["overview", "facts"] as const

const BACK = { href: "/network/captures", label: "Packet captures" }

/**
 * One packet capture, as a place of its own (the process page's shape):
 * a way back, the capture's line with its one command, three lines of what
 * it listened to and where the packets went (a wiring picture until 0.9.22,
 * #721), and the capture details on the Facts view.
 */
export function CapturePage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const params = useParams<{ id: string }>()
  const id = decodeSegment(params.id)
  if (!admin)
    return (
      <Page>
        <PageContext back={BACK} title="Packet capture" />
        <NeedsAdmin
          what="Packet captures"
          why="Packet bytes and filter tuples are private to administrators."
        />
      </Page>
    )

  return <CaptureMain key={id} id={id} />
}

function CaptureMain({ id }: { id: string }) {
  const [tab, setTab] = useDetailTab(TABS, { remember: "network.capture.tab" })
  const router = useRouter()
  const links = useCaptureLinks(true)
  const [done, setDone] = useState(false)
  const poll = usePoll(
    (signal) => get<CaptureRun>(`/network/captures/${encodeURIComponent(id)}`, undefined, signal),
    // A capture that has ended changes no more; it is read again only in
    // case it is deleted or expires under the open page.
    done ? 30_000 : 1500,
    [id],
  )
  const run = poll.data
  const finished = run ? captureFinished(run) : false
  if (finished !== done) setDone(finished)
  const missing = poll.error instanceof ApiError && poll.error.status === 404

  const frame = {
    name: "Packet capture",
    stateKey: "network.capture.page",
    refresh: poll.refresh,
    back: BACK,
    title: run?.name ?? "Packet capture",
  }

  if (!run)
    return (
      <DetailPage
        {...frame}
        identity={
          !poll.error && (
            <IdentityHeader
              loading
              fallback={Crosshair}
              state={<Bone className="w-24 text-body" />}
              command
              menu={false}
            />
          )
        }
      >
        {missing ? (
          <EmptyState
            icon={Crosshair}
            title="No capture with that ID is kept"
            description="Captures expire after 24 hours, and a deleted one is gone with its packets."
            action={
              <Button asChild size="sm" variant="outline">
                <Link href="/network/captures">All captures</Link>
              </Button>
            }
          />
        ) : poll.error ? (
          <ErrorState error={poll.error} onRetry={poll.refresh} retryable />
        ) : (
          <PageViewsWaiting>
            <LoadingRows rows={4} />
          </PageViewsWaiting>
        )}
      </DetailPage>
    )

  return (
    <section aria-label="Packet capture" className="min-w-0 xl:h-full">
      <DetailPage
        {...frame}
        identity={
          <>
            <CaptureIdentity
              run={run}
              links={links}
              onChanged={poll.refresh}
              onDeleted={() => router.push(BACK.href)}
            />
            <StaleNotice
              error={poll.error}
              refresh={poll.refresh}
              lastSuccess={poll.lastSuccess}
              reading="capture evidence"
            />
          </>
        }
      >
        <Tabs pageViews value={tab} onValueChange={setTab}>
          <ViewTabList
            label={`Views of ${run.name}`}
            views={[
              { key: "overview", label: "Overview" },
              { key: "facts", label: "Facts" },
            ]}
            value={tab}
          />
          <TabsContent value="overview">
            {tab === "overview" && <CaptureOverview run={run} links={links} />}
          </TabsContent>
          <TabsContent value="facts">{tab === "facts" && <CaptureFacts run={run} />}</TabsContent>
        </Tabs>
      </DetailPage>
    </section>
  )
}

/**
 * The capture's line: its state, the interface and filter, what it kept and
 * who asked; Download as the command once there is a file, Stop while it
 * runs, the rest behind the menu.
 */
function CaptureIdentity({
  run,
  links,
  onChanged,
  onDeleted,
}: {
  run: CaptureRun
  links?: NetworkLink[]
  onChanged: () => void
  onDeleted: () => void
}) {
  const actions = useCaptureActions(run, { onChanged, onDeleted })
  const reading = captureReading(run)
  const filter = captureFilter(run.request)
  return (
    <>
      <IdentityHeader
        label={`About ${run.name}`}
        logo={
          <StateMark
            {...interfaceMark(run.request.interface, links)}
            tone={reading.tone}
            size="lg"
          />
        }
        title={<span className="truncate">{run.name}</span>}
        state={<Status {...reading} className="text-body" />}
        facts={
          <>
            <Fact mono className="text-foreground">
              {run.request.interface}
            </Fact>
            <Fact>{filter.title}</Fact>
            {run.result && (
              <Fact className="numeric">
                {plural(run.result.packets, "packet")} · {bytes(run.result.bytes)}
              </Fact>
            )}
            <Fact>
              <time dateTime={run.createdAt} title={timestamp(run.createdAt)} className="numeric">
                {relativeTime(run.createdAt)}
              </time>
            </Fact>
          </>
        }
        command={
          actions.pcap ? (
            <Button asChild size="sm">
              <a href={actions.pcap} download>
                <Download className="size-3.5" />
                Download PCAP
              </a>
            </Button>
          ) : actions.stop ? (
            <Button
              size="sm"
              variant="outline"
              disabled={actions.stopping}
              pending={actions.stopping && run.status !== "cancelling"}
              onClick={actions.stop}
            >
              <StopCircle className="size-3.5" />
              {actions.stopping ? "Stopping…" : "Stop capture"}
            </Button>
          ) : undefined
        }
        menu={
          <CaptureMenu
            run={run}
            actions={actions}
            omit={["pcap", "stop"]}
            label="Capture actions"
          />
        }
      />
      {actions.error && <ErrorState error={actions.error} />}
      {actions.dialog}
    </>
  )
}

function CaptureOverview({ run, links }: { run: CaptureRun; links?: NetworkLink[] }) {
  return (
    <div className="min-w-0 space-y-8">
      {run.error && (
        <Notice tone="warning" title="Capture incomplete">
          {run.error}
        </Notice>
      )}
      {run.status === "interrupted" && (
        <Notice tone="warning" title="Final cleanup is unverified">
          This capture was not restarted. A predecessor process is bounded by its independent host
          timeout; this record does not prove when that process stopped.
        </Notice>
      )}
      {run.status === "cancelling" && (
        <Notice tone="warning" title="Waiting for native cleanup">
          The record becomes cancelled after its runner returns from process-group cleanup.
        </Notice>
      )}
      <CaptureReadings run={run} links={links} />
      {(run.request.source || run.request.destination) && (
        <Panel framed>
          <PanelBody>
            <DetailList aria-label="Filter addresses" className="items-center gap-y-3">
              <CaptureAddresses request={run.request} />
            </DetailList>
          </PanelBody>
        </Panel>
      )}
      {run.request.incidentRunId && <RelatedRun id={run.request.incidentRunId} capture={run} />}
    </div>
  )
}

/**
 * The saved run this capture was started for. The reference and the two
 * start times are all that connect them, and the line under the card says so.
 */
function RelatedRun({ id, capture }: { id: string; capture: CaptureRun }) {
  const poll = usePoll(
    (signal) =>
      get<{
        id: string
        name: string
        kind?: "investigation"
        request?: { tool: string }
        startedAt?: string
      }>(`/network/diagnostics/${encodeURIComponent(id)}`, undefined, signal),
    30000,
    [id],
  )
  const diagnostic = poll.data
  return (
    <Panel aria-label="Related saved run">
      <PanelHeader
        title="Related saved run"
        actions={
          <Explain label="What connects them">
            The reference and the start times connect the two. They do not show the same flow or the
            cause of an incident.
          </Explain>
        }
      />
      <PanelBody className="space-y-2">
        {diagnostic ? (
          <>
            <StaleNotice
              error={poll.error}
              refresh={poll.refresh}
              lastSuccess={poll.lastSuccess}
              reading="related diagnostic"
            />
            <ChoiceList>
              <ChoiceRow
                leading={
                  <StateMark
                    glyph={toolGlyph({
                      kind: diagnostic.kind,
                      request: diagnostic.request ?? { tool: "" },
                    })}
                    tone="notice"
                  />
                }
                title={diagnostic.name}
                verb={`Open saved run ${diagnostic.name}`}
                href={runHref(id)}
                description={
                  startedApart(diagnostic.startedAt, capture.startedAt) ??
                  (diagnostic.startedAt
                    ? `started ${timestamp(diagnostic.startedAt)}`
                    : "start not recorded")
                }
              />
            </ChoiceList>
          </>
        ) : poll.error ? (
          <ErrorState error={poll.error} onRetry={poll.refresh} />
        ) : (
          <ChoiceListSkeleton rows={1} lines={2} />
        )}
      </PanelBody>
    </Panel>
  )
}

/** A single reading hint cuts off even one IPv6 endpoint on a phone. */
function CaptureAddresses({ request }: { request: CaptureRun["request"] }) {
  return (
    <>
      <Detail label="From">
        {request.source ? (
          <CopyValue
            value={request.source}
            label="Copy source address"
            className="[&_code]:font-id"
          />
        ) : (
          "Any in this family"
        )}
      </Detail>
      <Detail label="To">
        {request.destination ? (
          <CopyValue
            value={request.destination}
            label="Copy destination address"
            className="[&_code]:font-id"
          />
        ) : (
          "Any in this family"
        )}
      </Detail>
    </>
  )
}

/** Everything the record holds, in the order a reader checks it. */
function CaptureFacts({ run }: { run: CaptureRun }) {
  const { request, result } = run
  const finished = captureFinished(run)
  const time = (value?: string, none = "Not recorded") =>
    value ? <time dateTime={value}>{timestamp(value)}</time> : none
  return (
    <div className="min-w-0 space-y-8">
      <Panel framed>
        <PanelBody>
          <DetailList aria-label="Capture facts" className="pointer-coarse:gap-y-3">
            <Detail label="Interface">
              <span className="font-id">{request.interface}</span>
              {result && (
                <span className="text-muted-foreground"> · index {result.interfaceIndex}</span>
              )}
            </Detail>
            <Detail label="Family">{familyWord(request.family)}</Detail>
            <Detail label="Protocol">{request.protocol}</Detail>
            <CaptureAddresses request={request} />
            <Detail label="Port filter">{request.port || "Any"}</Detail>
            <Detail label="Limits">
              {request.packets} packets · {request.seconds} s · {request.maxBytes} bytes
            </Detail>
            <Detail label="Snapshot">First {request.snapshotLength} bytes of each packet</Detail>
            <Detail label="Requested">
              {time(run.createdAt)} · {run.createdBy}
            </Detail>
            <Detail label="Started">{time(run.startedAt, "Not started")}</Detail>
            <Detail label="Ended">{time(run.endedAt, "Not ended")}</Detail>
            {result && (
              <>
                <Detail label="Observed packets">
                  {result.packets}
                  <span className="text-muted-foreground">
                    {finished
                      ? " · complete retained records"
                      : " · provisional until capture ends"}
                  </span>
                </Detail>
                <Detail label="PCAP bytes">
                  {result.bytes}
                  <span className="text-muted-foreground"> of {request.maxBytes}</span>
                </Detail>
                <Detail label="Kernel drops">
                  <span
                    className={
                      result.kernelDropped === undefined || result.kernelDropped > 0
                        ? "text-warning"
                        : undefined
                    }
                  >
                    {result.kernelDropped ?? "Unknown"}
                  </span>
                  <span className="text-muted-foreground">
                    {" "}
                    · only when the native tool reports it
                  </span>
                </Detail>
                <Detail label="Last progress">{time(result.checkedAt)}</Detail>
                <Detail label="Stop reason">{result.stopReason.replaceAll("_", " ")}</Detail>
                <Detail label="Interface readback">
                  {!finished
                    ? "Awaiting final readback"
                    : result.identityVerified
                      ? "Native index and attributes matched before and after"
                      : "Unknown or changed"}
                </Detail>
                {finished && (
                  <Detail label="Native process cleanup">
                    Exit {result.cleanup.exitCode} · TERM{" "}
                    {result.cleanup.termSent ? "sent" : "not sent"} · KILL{" "}
                    {result.cleanup.killSent ? "sent" : "not sent"}
                  </Detail>
                )}
                <Detail label="Partial trailing packet">
                  {result.partialPacket ? "Omitted from the artifact" : "None recorded"}
                </Detail>
                {result.sha256 && (
                  <Detail label="Artifact SHA-256">
                    <span className="font-mono wrap-anywhere">{result.sha256}</span>
                  </Detail>
                )}
              </>
            )}
          </DetailList>
        </PanelBody>
      </Panel>
      {run.limitations.length > 0 && (
        <Panel aria-label="Scope and limitations">
          <PanelHeader title="Scope and limitations" />
          <PanelBody>
            <ul className="space-y-1.5">
              {run.limitations.map((limit) => (
                <li key={limit} className="text-body text-muted-foreground">
                  {limit}
                </li>
              ))}
            </ul>
          </PanelBody>
        </Panel>
      )}
      {result?.nativeSummary && (
        <Panel aria-label="Native capture summary">
          <PanelHeader title="Native capture summary" />
          <PanelBody>
            <Well className="max-h-64 wrap-anywhere whitespace-pre-wrap">
              {result.nativeSummary}
            </Well>
          </PanelBody>
        </Panel>
      )}
    </div>
  )
}
