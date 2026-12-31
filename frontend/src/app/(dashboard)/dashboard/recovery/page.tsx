"use client"

import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Detail, DetailList } from "@/components/detail-list"
import { Fact } from "@/components/fact-line"
import { Lifebuoy, RotateClockwise } from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { Page, PageContext } from "@/components/page"
import {
  checklist,
  recommendations,
  recoverySummary,
  type Check,
} from "@/components/recovery/checklist"
import { Section } from "@/components/section"
import { StaleNotice } from "@/components/stale"
import { ErrorState, NeedsAdmin } from "@/components/state"
import { Status, type DotTone } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { useColumnWidth } from "@/hooks/use-column-width"
import { usePoll } from "@/hooks/use-poll"
import { useSelfUpdate } from "@/hooks/use-self-update"
import { get } from "@/lib/api"
import type { DashboardHealth } from "@/lib/dashboard-health"
import { plural } from "@/lib/format"
import type { HostAlerts } from "@/lib/host-alerts"
import type { BackupArchiveKey, BackupResourceReport } from "@/lib/types"

const tone: Record<Check["status"], DotTone> = {
  Urgent: "danger",
  Review: "warning",
  Unknown: "unknown",
  Checked: "running",
}

function Checks({ rows }: { rows: Check[] }) {
  const [list, width] = useColumnWidth<HTMLUListElement>("rem")
  const wide = width >= 40
  // Under 16rem, a phone at twice its text size, a choice row puts its end on
  // a line above the name. There the status follows the name instead.
  const stacked = width > 0 && width < 16
  return (
    <ChoiceList ref={list}>
      {rows.map((row, index) => {
        // An explanation may include every last-known alert. Keep it whole
        // between the check and its status, or below both in a narrow list.
        const evidence = (
          <span
            className={
              wide
                ? "block text-body wrap-anywhere whitespace-normal"
                : "min-w-0 text-hint wrap-anywhere text-muted-foreground"
            }
          >
            {row.evidence}
          </span>
        )
        const status = (
          <Status
            className={wide ? "w-20 justify-end" : undefined}
            label={row.status}
            tone={tone[row.status]}
          />
        )
        return (
          <ChoiceRow
            key={`${row.title}-${index}`}
            title={row.title}
            wrapTitle
            verb={`Review ${row.title}`}
            href={row.href}
            columns={wide}
            description={wide && evidence}
            trailing={!stacked && status}
            className={wide ? "gap-6 py-2" : "gap-0.5 py-2"}
          >
            {/* One value: two empty ones are still something under the line, and a
                row with something under its line does not centre it. */}
            {!wide && (
              <>
                {stacked && status}
                {evidence}
              </>
            )}
          </ChoiceRow>
        )
      })}
    </ChoiceList>
  )
}

export default function RecoveryPage() {
  const { can } = useAuth()
  return (
    <Page rise>
      <PageContext title="Recovery" />
      {can("system.admin") ? <Recovery /> : <NeedsAdmin what="Recovery checks" />}
    </Page>
  )
}

function Recovery() {
  const coverage = usePoll(
    (signal) => get<BackupResourceReport>("/backups/resources", undefined, signal),
    60000,
  )
  const key = usePoll((signal) => get<BackupArchiveKey>("/backups/key", undefined, signal), 60000)
  const health = usePoll(
    (signal) => get<DashboardHealth>("/dashboard/health", undefined, signal),
    30000,
  )
  const alerts = usePoll((signal) => get<HostAlerts>("/system/alerts", undefined, signal), 30000)
  const update = useSelfUpdate()
  const reads = [
    { name: "backup coverage", ...coverage },
    { name: "backup key", ...key },
    { name: "dashboard health", ...health },
    { name: "host alerts", ...alerts },
    {
      name: "updates",
      data: update.report,
      lastSuccess: undefined,
      refresh: update.refresh,
      loading: update.loading,
      error: update.error,
    },
  ]
  const loading = reads.some((read) => read.loading && !read.data)
  const checks = checklist({
    report: coverage.data,
    key: key.data,
    update: update.report?.run,
  })
  const advice = recommendations(health.data, alerts.data)
  const unavailable =
    reads.filter((read) => read.error).length + Object.keys(coverage.data?.unavailable ?? {}).length
  const { state, partial, unknown, needsAttention } = recoverySummary(
    [...checks, ...advice],
    unavailable,
  )
  return (
    <>
      <IdentityHeader
        label="About recovery"
        title="Recovery"
        fallback={Lifebuoy}
        state={
          loading ? (
            <Status tone="unknown" label="Checking" />
          ) : (
            <Status tone={tone[state]} label={partial ? "Partial results" : state} />
          )
        }
        facts={
          <>
            {(needsAttention > 0 || (!loading && !partial)) && (
              <Fact>
                {needsAttention === 1 ? "1 needs attention" : `${needsAttention} need attention`}
              </Fact>
            )}
            {!loading && partial && (
              <Fact>
                {unknown
                  ? plural(unknown, "unknown check")
                  : `${plural(unavailable, "source")} unavailable`}
              </Fact>
            )}
            <Fact>Based on recorded checks</Fact>
          </>
        }
        command={
          <Button
            size="sm"
            variant="outline"
            onClick={() => reads.forEach((read) => read.refresh())}
          >
            <RotateClockwise aria-hidden />
            Refresh
          </Button>
        }
      />
      {reads.map(
        (read) =>
          read.error &&
          (read.data ? (
            <StaleNotice
              key={read.name}
              reading={read.name}
              error={read.error}
              refresh={read.refresh}
              lastSuccess={read.lastSuccess}
            />
          ) : (
            <ErrorState
              key={read.name}
              what={read.name}
              error={read.error}
              onRetry={read.refresh}
              retryable
            />
          )),
      )}
      {advice.length > 0 && (
        <Section title="Server health" count={advice.length}>
          <Checks rows={advice} />
        </Section>
      )}
      <Section title="Recovery checklist" link={{ href: "/backups", label: "Backups" }}>
        {loading && !coverage.data ? (
          <ChoiceListSkeleton rows={4} mark={false} />
        ) : (
          <Checks rows={checks} />
        )}
      </Section>
      <Section title="Prepare for server loss">
        <DetailList ruled>
          <Detail label="Master key">
            Keep the matching <code>.env</code> master key separate from backups.
          </Detail>
          <Detail label="Backup access">
            Check you can reach the backups without this server.
          </Detail>
          <Detail label="Restore test">Test a restore on an isolated machine.</Detail>
        </DetailList>
      </Section>
    </>
  )
}
