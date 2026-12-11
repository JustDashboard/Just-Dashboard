"use client"

import { get } from "@/lib/api"
import { plural, relativeTime } from "@/lib/format"
import { REQUEST_RANGES } from "@/lib/requests"
import type { ErrorGroup, ErrorReport } from "@/lib/types"
import { usePoll } from "@/hooks/use-poll"
import { useAuth } from "@/hooks/use-auth"
import { upstreamEndpoint } from "@/components/proxy/site-apps"
import { portsHref } from "@/components/proxy/ports-list"
import { FindingList, type Finding } from "@/components/finding-list"
import { Well } from "@/components/panel"
import { cn } from "@/lib/utils"

// The windows `/proxy/errors` reads the error log over (`trafficWindows` in
// handlers_proxy_traffic.go), which stop at a week. The request record's
// thirty days is not one of them: the server reads any other word as the last
// hour, and a "30d" segment would show that hour under its name.
export type ErrorWindow = Exclude<(typeof REQUEST_RANGES)[number]["id"], "30d">

/** The windows the error log is read over, as a segmented choice draws them. */
export const ERROR_WINDOWS = REQUEST_RANGES.flatMap((r) =>
  r.id === "30d" ? [] : [{ value: r.id, label: r.id === "15m" ? "15 min" : r.id }],
)

/** A remembered window, or the fallback where it is not one the server reads. */
export function errorWindow(stored: string, fallback: ErrorWindow): ErrorWindow {
  return ERROR_WINDOWS.some((w) => w.value === stored) ? (stored as ErrorWindow) : fallback
}

/** nginx's levels as the finding list's three: what stops a request, what warns, the rest. */
function findingLevel(level: string): Finding["level"] {
  if (level === "emerg" || level === "alert" || level === "crit" || level === "error") {
    return level === "error" ? "warning" : "critical"
  }
  if (level === "warn") return "warning"
  return "notice"
}

export function isActionableProxyError(group: Pick<ErrorGroup, "level">) {
  return findingLevel(group.level) !== "notice"
}

/**
 * One group as a finding: the failure in words when nginx's line is one the
 * server recognises, and the pattern it was grouped by when it is not, so an
 * unexplained line is still shown as nginx wrote it.
 */
export function errorFinding(
  group: ErrorGroup,
  context: { site?: string; mayConfigure?: boolean; labelOf?: (site: string) => string } = {},
): Finding {
  // A read of every log says whose each failure is; a read of one site's
  // does not repeat the site on every line.
  const whose =
    group.site && !context.site ? ` · ${context.labelOf?.(group.site) ?? group.site}` : ""
  const where = `${whose}${group.upstream ? ` · ${group.upstream}` : ""}`
  const site = context.site ?? group.site
  const endpoint = group.upstream ? upstreamEndpoint(group.upstream) : undefined
  const local =
    endpoint &&
    (endpoint.host === "localhost" ||
      endpoint.host.startsWith("127.") ||
      endpoint.host === "[::1]" ||
      endpoint.host === "0.0.0.0")
  const action = site
    ? { label: "Inspect site", href: `/proxy/sites/${encodeURIComponent(site)}` }
    : local
      ? { label: "Inspect upstream owner", href: portsHref({ q: `port:${endpoint.port}` }) }
      : context.mayConfigure
        ? { label: "Inspect nginx configuration", href: "/proxy/config" }
        : undefined
  return {
    id: `${group.site ?? ""}:${group.level}:${group.pattern}:${group.upstream ?? ""}`,
    level: findingLevel(group.level),
    title: group.title || group.pattern,
    detail: `${plural(group.count, "time")}, last ${relativeTime(group.last)}${where}`,
    advice: group.advice,
    meta: <span className="numeric">{group.count.toLocaleString()}</span>,
    extra: <Well className="break-all whitespace-pre-wrap">{group.sample}</Well>,
    action,
  }
}

/**
 * Where the report was read from, on the line under its findings: the one
 * file, or for a read of every log how many were opened, each of them and
 * what it held on a pointer.
 */
function readFrom(
  report: ErrorReport,
  site: string | undefined,
): { text: string; title: string; mono?: boolean } {
  if (report.scope !== "all") {
    const text = report.scope === "shared" ? `${report.path}, ${site}'s lines` : report.path
    return { text, title: report.path, mono: true }
  }
  const sources = report.sources ?? []
  const written = sources.filter((source) => source.exists)
  return {
    text: `Read from ${plural(written.length, "error log")}`,
    title: sources
      .map((source) => `${source.path}: ${source.note ?? plural(source.lines, "line")}`)
      .join("\n"),
  }
}

/** What the counts leave out, when anything: a cut read or an ungrouped tail. */
function readNotes(report: ErrorReport): string[] {
  return [
    !report.complete &&
      (report.scope === "all"
        ? "A log was longer than the 8 MB read from its end, or was not read, so each count is a floor."
        : "Only the log's last 8 MB was read, so each count is a floor."),
    (report.ungrouped ?? 0) > 0 &&
      `${plural(report.ungrouped ?? 0, "line")} of rarer failures are not grouped.`,
    report.note,
  ].filter((note): note is string => Boolean(note))
}

/**
 * The error log over the window, grouped: a site's own log, or nginx's
 * narrowed to its names; with no site, every error log nginx writes — its
 * main one and each site's own — as one report. Read by the page rather than
 * by the list, so the view's tab can carry the count its rows add up to.
 *
 * With no site it read nginx's main log alone, which holds only the lines of
 * sites that name no log of their own: every route a deployment writes names
 * one, so "every site" was an empty file on a host whose sites were failing
 * into theirs.
 */
export function useErrorReport(site: string | undefined, range: string, enabled = true) {
  return usePoll(
    (signal) =>
      get<ErrorReport>(
        "/proxy/errors",
        site ? { window: range, site } : { window: range, scope: "all" },
        signal,
      ),
    30_000,
    [site ?? "", range],
    { enabled },
  )
}

/** The failures a report holds that somebody can act on: what the view lists and its tab counts. */
export function actionableCount(report: ErrorReport | undefined): number | undefined {
  if (!report) return undefined
  return report.groups.filter(isActionableProxyError).reduce((n, group) => n + group.count, 0)
}

/**
 * The groups as findings, worst first as the list orders them, with the file
 * they were read from and what the counts leave out on one quiet line under
 * them. A log that was not read has nothing to be clean about, so its reason
 * is said plainly rather than beside a tick.
 */
export function ErrorLog({
  report,
  site,
  labelOf,
}: {
  report: ErrorReport
  /** The site the read was narrowed to, which its findings point back at. */
  site?: string
  /** The name a site's visitors type, for a read of every log, which names each failure's site. */
  labelOf?: (site: string) => string
}) {
  const { can } = useAuth()
  const notes = readNotes(report)
  const where = readFrom(report, site)
  return (
    <div className="animate-rise space-y-3">
      {report.groups.length === 0 && (report.note || !report.exists) ? (
        <p className="text-body text-muted-foreground">
          {report.note ?? "The error log has not been written yet."}
        </p>
      ) : (
        <FindingList
          findings={report.groups
            .filter(isActionableProxyError)
            .map((group) =>
              errorFinding(group, { site, labelOf, mayConfigure: can("system.admin") }),
            )}
          emptyLabel="nginx logged no errors in this window"
        />
      )}
      <p className="flex min-w-0 flex-wrap gap-x-2 text-hint text-muted-foreground">
        <span className={cn("truncate", where.mono && "font-mono")} title={where.title}>
          {where.text}
        </span>
        {report.groups.length > 0 && notes.length > 0 && <span>{notes.join(" ")}</span>}
      </p>
    </div>
  )
}
