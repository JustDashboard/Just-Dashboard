"use client"

import { TextLink } from "@/components/inline-link"
import { Bug, DesktopDevice, Globe, Terminal, Warning } from "@/components/icons"
import { cn } from "@/lib/utils"
import { bytes, clock, percent as formatPercent, plural, sharePercent } from "@/lib/format"
import type { RequestEntry, RequestFacet, RequestSummary } from "@/lib/types"
import { agentProduct, networkOf, refererProduct } from "@/lib/clients"
import { latencyWords } from "@/lib/latency-words"
import { latency, latencyTone, statusClass, statusWord, type StatusClass } from "@/lib/requests"
import { NETWORK_GLYPH } from "@/components/client-mark"
import { DimActions } from "@/components/icon-action"
import { ProductGlyph } from "@/components/product-logo"
import { useIsPhone } from "@/hooks/use-mobile"
import { RankList, SplitBar } from "@/components/rank-list"
import { Fact, FactLine } from "@/components/fact-line"
import { PanelHeader } from "@/components/panel"
import { Notice } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { BlurFade } from "@/components/ui/blur-fade"
import { Visitors } from "@/components/deploy/audience"
import { LatencyReadings } from "@/components/deploy/latency-readings"
import type { RequestBlockState } from "@/components/deploy/request-blocks"
import {
  Address,
  MethodWord,
  RequestPath,
  StatusCode,
  isPrivate,
} from "@/components/deploy/request-marks"

/**
 * The readings the window already computes, drawn.
 *
 * The rows say what happened; these say what it adds up to: who the people
 * were and what they opened, how the response times spread, which page is
 * failing, which address is trying doors, how much of the traffic is a bot,
 * where visitors came from, and which route the slow tenth belongs to. Each list is a plain block — a head, a hairline, rows —
 * because six framed boxes under a chart is six boxes, and the reader is here
 * to compare. The heads are 13px and semibold, a step above the 12px rows
 * they open; as small-caps eyebrows they were the quietest line in each block
 * (§8's argument about `FormSection`, one rung down).
 *
 * Everything in the lists is drawn as what it is (§14): a path in the path
 * hue, a status code in its family's colour, a referrer as the site it is, a
 * browser or a crawler as its own mark, an address as the network it sits on.
 * A column of ten grey strings is read; a column of marks is scanned.
 *
 * Two columns rather than three: the lists differ in length, and a
 * three-column grid left a hole under every short one. The long list leads
 * the left column; the right holds the short ones in turn. The response times
 * span both, because they are the window's shape rather than one of its lists.
 *
 * Every row that names a path, an address, a domain, an agent, a site, a code
 * or a latency narrows the rows above to it on a click — through the API's
 * own `path`, `client`, `host`, `agent`, `referer`, `status` and `minMs` — so
 * a spike on the chart, a failing path here and the requests behind it are
 * one motion rather than three.
 */
export function TrafficFacets({
  summary,
  slowest,
  latencyKnown,
  threshold,
  onFilterPath,
  onFilterClient,
  onFilterHost,
  onFilterAgent,
  onFilterReferer,
  onFilterStatus,
  onFilterSlow,
  onBlock,
  blockState,
  blockUnavailable,
  dockerIngress,
}: {
  summary: RequestSummary
  slowest?: RequestEntry[]
  latencyKnown: boolean
  /** The enabled latency alert's line, named over the response times. */
  threshold?: number
  onFilterPath: (path: string) => void
  onFilterClient: (ip: string) => void
  onFilterHost: (host: string) => void
  /** An agent family, as the Agents list names it. */
  onFilterAgent: (agent: string) => void
  /** A referring site, as Came from names it. */
  onFilterReferer: (site: string) => void
  onFilterStatus: (code: number) => void
  onFilterSlow: (ms: number) => void
  /** Deny an address at the firewall. Absent for a role that may not. */
  onBlock?: (ip: string) => void
  blockState?: (ip: string) => RequestBlockState
  blockUnavailable?: string
  dockerIngress?: boolean
}) {
  const agents = summary.agents.map((facet) => ({ facet, agent: agentProduct(facet.value) }))
  const counted = agents.reduce((n, { facet }) => n + facet.count, 0)
  const share = (kind: string) =>
    counted > 0
      ? Math.round(
          (agents
            .filter(({ agent }) => agent.kind === kind)
            .reduce((n, { facet }) => n + facet.count, 0) /
            counted) *
            100,
        )
      : 0
  const ofTotal = (count: number) => (summary.total > 0 ? count / summary.total : 0)
  const perAnswer = summary.total > 0 ? summary.bytes / summary.total : 0
  const heaviest = [...summary.paths]
    .filter((path) => (path.bytes ?? 0) > 0)
    .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
    .slice(0, 5)
  const scanners = new Set(summary.scanners.map((scanner) => scanner.value))
  const actionableScanners = summary.scanners.filter(
    (scanner) => blockState?.(scanner.value) !== "saved",
  )
  // One trailing column down the right-hand lists — the Block verb's, a bot's
  // tag, nothing — so Clients, Agents and Status codes end their bars on one
  // line and the figures stay the last column. As wide as Block where the
  // role may block, as wide as the tag where it may not.
  const slot = onBlock ? "w-16" : "w-8"
  // A phone has no room for what a row says beside its name.
  const phone = useIsPhone()
  const cut = agents.length >= SHOWN ? ` of the top ${SHOWN}` : ""

  return (
    <div className="flex flex-col gap-8 px-3 py-5">
      {actionableScanners.length > 0 && (
        <BlurFade>
          <Scanners
            summary={{ ...summary, scanners: actionableScanners }}
            onBlock={onBlock}
            blockState={blockState}
            blockUnavailable={blockUnavailable}
            dockerIngress={dockerIngress}
            onFilterClient={onFilterClient}
            onFilterPath={onFilterPath}
          />
        </BlurFade>
      )}

      {summary.audience && (
        <Visitors audience={summary.audience} onFilterClient={onFilterClient} index={1} />
      )}

      {latencyKnown && summary.latency && (
        <Facet
          title="Response times"
          reading={
            threshold !== undefined
              ? `your alert fires past ${latency(threshold)}`
              : "press a figure to see those requests"
          }
          index={2}
        >
          <LatencyReadings latency={summary.latency} threshold={threshold} onPick={onFilterSlow} />
        </Facet>
      )}

      <div className="grid grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-8">
          <Facet title="Pages" reading={tally(summary.paths, "path")} index={2}>
            <RankList
              wrapHint={phone}
              items={rank(summary.paths).map((p) => ({
                key: p.value,
                label: <RequestPath path={p.value} />,
                shows: p.value,
                value: p.count.toLocaleString(),
                share: ofTotal(p.count),
                hint: pageHint(p, latencyKnown),
                title: `Show every request to ${p.value}`,
                onClick: () => onFilterPath(p.value),
              }))}
              emptyLabel="No requests in this window."
            />
            {/* What the pages weighed, as the line under them. It was a block
                of its own, two figures under two captions, further down. */}
            {summary.total > 0 && (
              <p className="numeric pt-2 text-hint text-muted-foreground">
                <span className="text-foreground">{bytes(summary.bytes)}</span> sent ·{" "}
                <span className="text-foreground">{bytes(perAnswer)}</span> each on average
              </p>
            )}
          </Facet>

          <Facet
            title="Came from"
            reading={summary.referers.length > 0 ? tally(summary.referers, "site") : undefined}
            index={3}
          >
            <RankList
              items={rank(summary.referers).map((r) => {
                const product = refererProduct(r.value)
                return {
                  key: r.value,
                  mark: product ? (
                    <ProductGlyph id={product} />
                  ) : (
                    <Globe className="size-3.5 text-muted-foreground" />
                  ),
                  mono: false,
                  label: r.value,
                  value: r.count.toLocaleString(),
                  share: r.count / Math.max(sumOf(summary.referers), 1),
                  title: `Show every request that came from ${r.value}`,
                  onClick: () => onFilterReferer(r.value),
                }
              })}
              emptyLabel="No outside referers — direct visits and the site's own links."
            />
          </Facet>

          {summary.hosts.length > 1 && (
            <Facet title="Domains" reading={plural(summary.hosts.length, "name")} index={4}>
              <RankList
                items={rank(summary.hosts).map((h) => ({
                  key: h.value,
                  mark: <Globe className="size-3.5 text-muted-foreground" />,
                  label: h.value,
                  value: h.count.toLocaleString(),
                  share: ofTotal(h.count),
                  hint:
                    h.errors > 0 ? (
                      <span className="text-destructive">{h.errors} × 5xx</span>
                    ) : undefined,
                  title: `Show every request to ${h.value}`,
                  onClick: () => onFilterHost(h.value),
                }))}
              />
            </Facet>
          )}

          {heaviest.length > 0 && (
            <Facet title="Heaviest pages" reading="of the busiest" index={5}>
              <RankList
                items={heaviest.map((p) => ({
                  key: p.value,
                  label: <RequestPath path={p.value} />,
                  shows: p.value,
                  value: bytes(p.bytes ?? 0, 0),
                  share: summary.bytes > 0 ? (p.bytes ?? 0) / summary.bytes : undefined,
                  title: `Show every request to ${p.value}`,
                  onClick: () => onFilterPath(p.value),
                }))}
              />
            </Facet>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-8">
          <Facet
            title="Addresses"
            reading={[
              tally(summary.clients, "address", "addresses"),
              scanners.size > 0 ? plural(scanners.size, "scanner") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            index={2}
          >
            <RankList
              wrapHint={phone}
              items={rank(summary.clients).map((c) => {
                const scanner = scanners.has(c.value) || (c.probes ?? 0) >= 3
                const network = networkOf(c.value)
                const Place = NETWORK_GLYPH[network.kind]
                return {
                  key: c.value,
                  mark: network.product ? (
                    <ProductGlyph id={network.product} />
                  ) : (
                    <Place className="size-3.5 text-muted-foreground" />
                  ),
                  label: <Address ip={c.value} />,
                  value: c.count.toLocaleString(),
                  share: ofTotal(c.count),
                  // The most telling thing about the address, and only that:
                  // the mark already draws the network, so beside a scanner's
                  // tell or a refusal count its word only cost the address
                  // its width on a phone.
                  hint: scanner ? (
                    <span className="text-warning">scanner · {c.probes} probes</span>
                  ) : (c.refused ?? 0) > 0 ? (
                    `${c.refused} refused`
                  ) : (
                    network.label
                  ),
                  title: `Show every request from ${c.value}`,
                  onClick: () => onFilterClient(c.value),
                  trailing: onBlock ? (
                    // A column of its own, always drawn and quiet until the
                    // row is under the pointer (§6): an address worth a deny
                    // rule gets the verb, one inside the network gets the
                    // same width of nothing so the figures still line up.
                    <DimActions
                      className={cn(slot, "justify-end", blockState?.(c.value) && "opacity-100")}
                    >
                      {blockState?.(c.value) === "saved" ? (
                        <span className="text-xs whitespace-nowrap text-muted-foreground">
                          Deny saved
                        </span>
                      ) : !isPrivate(c.value) ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={
                            Boolean(blockUnavailable) || blockState?.(c.value) === "blocking"
                          }
                          title={blockUnavailable || undefined}
                          onClick={() => onBlock(c.value)}
                        >
                          {blockState?.(c.value) === "blocking" ? "Blocking…" : "Block"}
                        </Button>
                      ) : null}
                    </DimActions>
                  ) : (
                    <span aria-hidden className={cn(slot, "shrink-0")} />
                  ),
                }
              })}
              emptyLabel="No clients in this window."
            />
          </Facet>

          <Facet
            title="Agents"
            reading={
              counted > 0
                ? `${share("bot")}% bots · ${share("browser")}% browsers${cut}`
                : undefined
            }
            index={3}
          >
            <RankList
              items={agents.slice(0, SHOWN).map(({ facet: a, agent }) => ({
                key: a.value,
                mark: agent.product ? (
                  <ProductGlyph id={agent.product} />
                ) : agent.kind === "bot" ? (
                  <Bug className="size-3.5 text-muted-foreground" />
                ) : agent.kind === "program" ? (
                  <Terminal className="size-3.5 text-muted-foreground" />
                ) : (
                  <DesktopDevice className="size-3.5 text-muted-foreground" />
                ),
                mono: false,
                label: a.value || "No user agent",
                value: a.count.toLocaleString(),
                share: ofTotal(a.count),
                hint:
                  a.errors > 0 ? (
                    <span className="text-destructive">{a.errors} × 5xx</span>
                  ) : undefined,
                title: a.value ? `Show every request from ${a.value}` : undefined,
                onClick: a.value ? () => onFilterAgent(a.value) : undefined,
                // The column's slot on every row, so the bars end on one line
                // whether the row is a bot or not.
                trailing: (
                  <span className={cn("flex shrink-0 justify-end", slot)}>
                    {agent.kind === "bot" && <Tag>bot</Tag>}
                  </span>
                ),
              }))}
              emptyLabel="No user agents recorded."
            />
          </Facet>

          <Facet title="Status codes" reading={<StatusReading summary={summary} />} index={4}>
            {summary.statuses.length > 0 && (
              <SplitBar
                className="mb-1.5"
                parts={summary.statuses.map((s) => ({
                  key: s.value,
                  count: s.count,
                  color: FAMILY_HUE[statusClass(Number(s.value))],
                }))}
                label={summary.statuses
                  .map((s) => `${sharePercent(ofTotal(s.count))} answered ${s.value}`)
                  .join(", ")}
              />
            )}
            <RankList
              items={summary.statuses.map((s) => {
                const code = Number(s.value)
                return {
                  key: s.value,
                  mono: false,
                  label: <StatusCode status={code} word />,
                  value: s.count.toLocaleString(),
                  share: ofTotal(s.count),
                  // Named by the code and its word the row shows ("404 Not
                  // found"), so a voice user says what they see (WCAG 2.5.3).
                  title: `Show every ${code} ${statusWord(code)}`,
                  onClick: () => onFilterStatus(code),
                  trailing: <span aria-hidden className={cn(slot, "shrink-0")} />,
                }
              })}
              emptyLabel="No requests in this window."
            />
          </Facet>

          {latencyKnown && (
            <Facet
              title="Slowest"
              reading={slowest && slowest.length > 0 ? `the ${slowest.length} longest` : undefined}
              index={5}
            >
              {slowest && slowest.length > 0 ? (
                <div className="@container/slow -mx-2 min-w-0">
                  <div
                    aria-hidden
                    className={cn(SLOW_COLUMNS, "h-6 px-2 text-micro text-muted-foreground")}
                  >
                    <span>Took</span>
                    <span>Status</span>
                    <span className="@max-2xs/slow:hidden">Request</span>
                    <span className="text-right max-sm:hidden">At</span>
                  </div>
                  <ul className="flex flex-col">
                    {slowest.map((e, i) => (
                      <li key={`${e.seq ?? i}`}>
                        <SlowRow entry={e} onFilterPath={onFilterPath} />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="py-3 text-hint text-muted-foreground">No timed requests yet.</p>
              )}
            </Facet>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * One block: a head that outranks the rows it opens, its reading at the
 * right, a hairline, the list. Each arrives a beat after the one before it,
 * as the fleet's cards do (§11 *arrived*). It arrives once: a filter or a new
 * window changes the figures in place rather than remounting the set.
 */
export function Facet({
  title,
  reading,
  index,
  children,
}: {
  title: string
  reading?: React.ReactNode
  index: number
  children: React.ReactNode
}) {
  return (
    <BlurFade delay={index * 0.04} className="min-w-0">
      <section className="min-w-0">
        <PanelHeader plain level={3} title={title} count={reading} className="mb-3" />
        {children}
      </section>
    </BlurFade>
  )
}

/**
 * A page's two telling figures, in one hint so it reads as one line: its
 * failures in the failure hue and its tail latency in amber once it is past a
 * second.
 */
function pageHint(p: RequestFacet, latencyKnown: boolean) {
  const timed = latencyKnown && p.p95 !== undefined
  if (p.errors === 0 && !timed) return undefined
  return (
    <>
      {p.errors > 0 && <span className="text-destructive">{p.errors} × 5xx</span>}
      {p.errors > 0 && timed && " · "}
      {timed && (
        <span className={cn(latencyTone(p.p95) === "warning" && "text-warning")}>
          {latencyWords("p95", latency(p.p95))}
        </span>
      )}
    </>
  )
}

/** The window's two failure shares, each in its family's hue when it is not zero. */
function StatusReading({ summary }: { summary: RequestSummary }) {
  const failing = summary.errorRate * 100
  const refused = summary.clientErrorRate * 100
  return (
    <FactLine nowrap>
      <Fact className={cn(failing > 0 && "text-destructive")}>{formatPercent(failing)} 5xx</Fact>
      <Fact className={cn(refused > 0 && "text-warning")}>{formatPercent(refused)} 4xx</Fact>
    </FactLine>
  )
}

/** One grid for the head and its rows, so a column of figures reads straight down. */
const SLOW_COLUMNS =
  "grid min-w-0 grid-cols-[3.5rem_2.5rem_minmax(0,1fr)] items-center gap-x-3 @max-2xs/slow:grid-cols-2 sm:grid-cols-[3.5rem_2.5rem_minmax(0,1fr)_4rem]"

/**
 * One of the window's slowest requests, in the head's columns: how long, how
 * it was answered, what it was and when. The figure is amber only past a
 * second: the slowest of a healthy window can be thirty milliseconds, and
 * colouring it anyway says nothing. On a phone the clock goes, not the path,
 * and the title still names the moment.
 */
function SlowRow({
  entry,
  onFilterPath,
}: {
  entry: RequestEntry
  onFilterPath: (path: string) => void
}) {
  const slow = latencyTone(entry.durationMs) === "warning"
  return (
    <button
      type="button"
      onClick={() => onFilterPath(entry.path)}
      aria-label={`Show every request to ${entry.path}`}
      title={`${clock(entry.time)} — Show every request to ${entry.path}`}
      className={cn(
        SLOW_COLUMNS,
        "h-8 w-full rounded-sm px-2 text-left font-id text-xs focus-ring-inset transition-colors hover:bg-row-hover @max-2xs/slow:h-auto @max-2xs/slow:py-2",
      )}
    >
      <span className={cn("numeric font-medium", slow ? "text-warning" : "text-foreground")}>
        {latency(entry.durationMs)}
      </span>
      <StatusCode status={entry.status} />
      <span className="flex min-w-0 items-baseline gap-2 @max-2xs/slow:col-span-full">
        <MethodWord method={entry.method} className="shrink-0" />
        <RequestPath
          path={entry.path}
          className="min-w-0 flex-1 @max-2xs/slow:wrap-anywhere @max-2xs/slow:whitespace-normal"
        />
      </span>
      <span className="numeric text-right text-muted-foreground max-sm:hidden">
        {clock(entry.time)}
      </span>
    </button>
  )
}

/**
 * The clients that tried the doors a script tries on every host. A notice
 * because it asks for a decision — whether to deny them — and it carries its
 * own verb for each (§14: a notice is for what the reader has to act on; a
 * `Notice` that carries its own button, as the Packages page's do).
 *
 * Laid out as the lists under it are: the addresses as ranked rows, each with
 * its probes as an amber bar against the busiest and Block in a column of its
 * own; and beside them the paths they asked for, ranked the same way. It was one column of addresses hugging the
 * left of a notice as wide as the pane, each Block landing wherever its probe
 * count happened to end, and a line of four paths.
 */
function Scanners({
  summary,
  onBlock,
  blockState,
  blockUnavailable,
  dockerIngress,
  onFilterClient,
  onFilterPath,
}: {
  summary: RequestSummary
  onBlock?: (ip: string) => void
  blockState?: (ip: string) => RequestBlockState
  blockUnavailable?: string
  dockerIngress?: boolean
  onFilterClient: (ip: string) => void
  onFilterPath: (path: string) => void
}) {
  const scanners = summary.scanners
  const probed = scanners.reduce((n, scanner) => n + (scanner.probes ?? 0), 0)
  return (
    <Notice
      tone="warning"
      icon={Warning}
      className="p-4"
      title={
        <>
          <span>Scanners</span>
          <span className="font-normal text-muted-foreground">
            {" "}
            · {plural(scanners.length, "address", "addresses")} · {plural(probed, "probe")} refused
          </span>
        </>
      }
    >
      {onBlock && (blockUnavailable || dockerIngress) && (
        <p className="pb-2 text-hint">
          {blockUnavailable ||
            "Block saves a host firewall deny. Docker-published ingress ports can bypass it."}{" "}
          <TextLink href="/network/firewall">Open Firewall</TextLink>
        </p>
      )}
      <div className="grid gap-x-8 gap-y-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <p className="pb-1 text-hint text-muted-foreground">Addresses, by probes</p>
          <RankList
            items={scanners.map((scanner) => {
              const network = networkOf(scanner.value)
              const Place = NETWORK_GLYPH[network.kind]
              const state = blockState?.(scanner.value)
              return {
                key: scanner.value,
                mark: network.product ? (
                  <ProductGlyph id={network.product} />
                ) : (
                  <Place className="size-3.5 text-muted-foreground" />
                ),
                label: <Address ip={scanner.value} />,
                shows: scanner.value,
                value: (scanner.probes ?? 0).toLocaleString(),
                title: `Only the requests from ${scanner.value}`,
                onClick: () => onFilterClient(scanner.value),
                trailing: onBlock ? (
                  // As wide as the verb on a phone, where a fixed column took
                  // the width the address needed; a column from `sm`, so the
                  // figures still end on one line.
                  <span className="flex justify-end sm:w-20">
                    {!isPrivate(scanner.value) && (
                      <Button
                        size="xs"
                        variant="outline"
                        className="text-destructive hover:text-destructive"
                        disabled={Boolean(blockUnavailable) || state === "blocking"}
                        title={blockUnavailable || undefined}
                        onClick={() => onBlock(scanner.value)}
                      >
                        {state === "blocking" ? "Blocking…" : "Block"}
                      </Button>
                    )}
                  </span>
                ) : undefined,
              }
            })}
          />
        </div>
        <div className="min-w-0">
          <p className="pb-1 text-hint text-muted-foreground">Paths they tried</p>
          <RankList
            items={summary.probes.slice(0, 6).map((probe) => ({
              key: probe.value,
              label: <RequestPath path={probe.value} />,
              shows: probe.value,
              value: probe.count.toLocaleString(),
              title: `Show every request to ${probe.value}`,
              onClick: () => onFilterPath(probe.value),
            }))}
          />
          {summary.probes.length > 6 && (
            <p className="pt-1 text-hint text-muted-foreground">
              and {plural(summary.probes.length - 6, "more path")}
            </p>
          )}
        </div>
      </div>
    </Notice>
  )
}

/** How many rows a list draws. */
const SHOWN = 8

function rank(facets: RequestFacet[]) {
  return facets.slice(0, SHOWN)
}

/**
 * A list's reading says only what is known. The server caps each list (ten
 * addresses, ten sites, twelve paths) and this draws the first eight, so a
 * full list is the top of a longer one: "top 8", never "10 addresses" over
 * eight rows of a window that saw three hundred.
 */
function tally(facets: RequestFacet[], one: string, many?: string) {
  return facets.length >= SHOWN ? `top ${SHOWN}` : plural(facets.length, one, many)
}

function sumOf(facets: RequestFacet[]) {
  return facets.reduce((n, f) => n + f.count, 0)
}

/** A status family's colour, as the status codes' own words are drawn in it. */
export const FAMILY_HUE: Record<StatusClass, string> = {
  "2xx": "var(--success)",
  "3xx": "var(--tag-cyan)",
  "4xx": "var(--warning)",
  "5xx": "var(--destructive)",
  "1xx": "var(--tag-slate)",
  other: "var(--tag-slate)",
}
