"use client"

import { useState } from "react"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Fact } from "@/components/fact-line"
import {
  Archive,
  ChartActivity,
  Logs,
  Rocket,
  RotateClockwise,
  SettingsGear,
} from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { JobConsole, useJobConsole } from "@/components/job-console"
import { Modal } from "@/components/modal"
import {
  filters,
  operations,
  searchOperations,
  type OperationFilter,
} from "@/components/operations/model"
import { Page, PageContext } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { StaleNotice } from "@/components/stale"
import { EmptyState, ErrorState } from "@/components/state"
import { Status, type DotTone } from "@/components/status-dot"
import { ListToolbar } from "@/components/toolbar"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { useHiddenSections } from "@/hooks/use-hidden-sections"
import { usePoll } from "@/hooks/use-poll"
import { useSelfUpdate } from "@/hooks/use-self-update"
import { get } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import type { BackupJob, DashboardConfigReport, DeploymentFleet, Job } from "@/lib/types"
import { useSessionState } from "@/lib/view-state"

const marks = { Job: ChartActivity, Deployment: Rocket, Backup: Archive, Maintenance: SettingsGear }
const tones: Record<Exclude<OperationFilter, "All">, DotTone> = {
  "In progress": "notice",
  Failed: "danger",
  Finished: "running",
}

export default function OperationsPage() {
  const { can } = useAuth()
  const { hidden } = useHiddenSections()
  const admin = can("system.admin")
  const deploy = !hidden.has("deploy")
  const backup = !hidden.has("backups")
  const jobs = usePoll((signal) => get<Job[]>("/jobs/", undefined, signal), 5000, [], {
    key: "/jobs",
  })
  const fleet = usePoll(
    (signal) => get<DeploymentFleet>("/deploy/", { view: "fleet" }, signal),
    10000,
    [],
    { enabled: deploy },
  )
  const backups = usePoll((signal) => get<BackupJob[]>("/backups/", undefined, signal), 15000, [], {
    enabled: backup,
  })
  const config = usePoll(
    (signal) => get<DashboardConfigReport>("/dashboard/config", undefined, signal),
    15000,
    [],
    { enabled: admin },
  )
  const update = useSelfUpdate()
  const monitor = useJobConsole({ recentJobs: jobs.data })
  const [search, setSearch] = useSessionState("operations.search", "")
  const [filter, setFilter] = useSessionState<OperationFilter>("operations.filter", "All")
  const [limit, setLimit] = useState(50)

  // A disabled poll can still hold its last answer. Drop it immediately if
  // a section is hidden or the current account loses administrator access.
  const rows = operations({
    jobs: jobs.data,
    fleet: deploy ? fleet.data : undefined,
    backups: backup ? backups.data : undefined,
    config: admin ? config.data?.run : undefined,
    update: update.report?.run,
  })
  const reads = [
    { name: "jobs", ...jobs },
    ...(deploy ? [{ name: "deployments", ...fleet }] : []),
    ...(backup ? [{ name: "backups", ...backups }] : []),
    ...(admin ? [{ name: "configuration", ...config }] : []),
    {
      name: "updates",
      data: update.report,
      error: update.error,
      loading: update.loading,
      refresh: update.refresh,
      lastSuccess: undefined,
    },
  ]
  const loading = reads.some((read) => read.loading && !read.data)
  const partial = reads.some((read) => read.error)
  const running = rows.filter((row) => row.outcome === "In progress").length
  const matches = searchOperations(rows, search)
  const visible = filter === "All" ? matches : matches.filter((row) => row.outcome === filter)

  return (
    <Page rise>
      <PageContext title="Operations" />
      <IdentityHeader
        label="About operations"
        title="Operations"
        fallback={Logs}
        state={
          partial ? (
            <Status tone="warning" label="Partial results" />
          ) : loading ? (
            <Status tone="unknown" label="Reading" />
          ) : (
            <Status
              tone={running ? "notice" : "stopped"}
              live={running > 0}
              label={running ? `${running} in progress` : "Idle"}
            />
          )
        }
        facts={
          <>
            <Fact>{deploy ? "Recent jobs and deployments" : "Recent jobs"}</Fact>
            {backup && <Fact>Latest run per backup</Fact>}
            <Fact>Dashboard maintenance</Fact>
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
      {rows.length > 0 && (
        <ListToolbar
          search={
            <SearchInput
              aria-label="Search operations"
              placeholder="Search operations"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setLimit(50)
              }}
              clearable
            />
          }
          chips={
            <ChipStrip>
              {filters.map((option) => (
                <FilterChip
                  key={option}
                  selected={filter === option}
                  onClick={() => {
                    setFilter(option)
                    setLimit(50)
                  }}
                >
                  {option}
                  <ChipCount>
                    {option === "All"
                      ? matches.length
                      : matches.filter((row) => row.outcome === option).length}
                  </ChipCount>
                </FilterChip>
              ))}
            </ChipStrip>
          }
        />
      )}
      {loading && !rows.length ? (
        <ChoiceListSkeleton rows={5} />
      ) : visible.length ? (
        <ChoiceList>
          {visible.slice(0, limit).map((row) => {
            const Mark = marks[row.kind]
            const target = row.target
            const idle = row.status === "cancelled" || row.status === "superseded"
            return (
              <ChoiceRow
                key={row.key}
                title={row.title}
                verb={`Open ${row.title}`}
                leading={<Mark aria-hidden className="size-5 text-muted-foreground" />}
                description={
                  <>
                    {row.kind} ·{" "}
                    <time dateTime={row.when} title={row.when}>
                      {relativeTime(row.when)}
                    </time>
                  </>
                }
                trailing={
                  <Status
                    tone={idle ? "stopped" : tones[row.outcome]}
                    live={row.outcome === "In progress"}
                    label={row.status.replaceAll("_", " ")}
                  />
                }
                {...("href" in target
                  ? { href: target.href }
                  : { onSelect: () => void monitor.open(target.jobId) })}
              />
            )
          })}
        </ChoiceList>
      ) : (
        <EmptyState
          title={
            !rows.length
              ? partial
                ? "No results from the available sources"
                : "No recent operations"
              : "No matching operations"
          }
          action={
            rows.length ? (
              <Button
                variant="outline"
                onClick={() => {
                  setSearch("")
                  setFilter("All")
                }}
              >
                Clear filters
              </Button>
            ) : undefined
          }
        />
      )}
      {visible.length > limit && (
        <Button variant="outline" onClick={() => setLimit(limit + 50)}>
          Show more
        </Button>
      )}
      <Modal
        open={!!monitor.job}
        onOpenChange={(open) => {
          if (!open) monitor.dismiss()
        }}
        title="Job output"
        initialFocus="body"
        size="lg"
      >
        <JobConsole job={monitor.job} lines={monitor.lines} />
      </Modal>
    </Page>
  )
}
