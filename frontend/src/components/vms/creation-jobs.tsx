"use client"

import Link from "@/components/link"
import { useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { useConfirm } from "@/components/confirm-dialog"
import { JobConsole, RecentJobs, useJobConsole } from "@/components/job-console"
import { LoadingRows } from "@/components/loading"
import { Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import type { Job } from "@/lib/types"
import { providerHref, providerName } from "@/lib/vms"

export function CreationInProgress({ jobs }: { jobs: Job[] }) {
  return jobs
    .filter((job) => job.status === "running")
    .map((job) => {
      const provider = job.kind.slice("vms.create.".length)
      return (
        <Notice
          key={job.id}
          title={`Creating ${job.target} on ${providerName(provider)}`}
          live="status"
          action={
            <Button size="sm" variant="outline" asChild>
              <Link href={`${providerHref(provider)}?job=${encodeURIComponent(job.id)}`}>
                View progress
              </Link>
            </Button>
          }
        />
      )
    })
}

// A copied URL can only open a job listed under this provider. Reading a
// transcript, returning with Back and refreshing must never start a new run.
export function CreationHistory({
  jobs,
  provider,
  refresh,
}: {
  jobs: Job[]
  provider: string
  refresh: () => void
}) {
  const asked = useSearchParams().get("job")
  const active = jobs.find((entry) => entry.status === "running")
  const selected = jobs.find((entry) => entry.id === asked) ?? active
  const select = (id?: string) => {
    const url = new URL(window.location.href)
    if (id) url.searchParams.set("job", id)
    else url.searchParams.delete("job")
    window.history.replaceState(null, "", url)
  }
  const previous = useRef(active?.id)
  useEffect(() => {
    if (previous.current && previous.current !== active?.id) refresh()
    previous.current = active?.id
  }, [active?.id, refresh])
  if (!jobs.length && !asked) return null
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {asked && selected?.id !== asked && (
        <Notice
          tone="warning"
          title="This operation is no longer in the provider’s history."
          action={
            <Button variant="outline" size="sm" onClick={() => select()}>
              Dismiss
            </Button>
          }
        />
      )}
      {selected && (
        <CreationConsole
          key={selected.id}
          id={selected.id}
          jobs={jobs}
          dismiss={active?.id === selected.id ? undefined : () => select()}
        />
      )}
      <RecentJobs kinds={[`vms.create.${provider}`]} onOpen={select} />
    </div>
  )
}

function CreationConsole({ id, jobs, dismiss }: { id: string; jobs: Job[]; dismiss?: () => void }) {
  const { job, lines, open, cancel } = useJobConsole({ recentJobs: jobs })
  const { confirm, dialog } = useConfirm()
  const [attempt, retry] = useState(0)
  const [finished, setFinished] = useState(-1)
  useEffect(() => {
    let active = true
    void open(id).then(() => {
      if (active) setFinished(attempt)
    })
    return () => {
      active = false
    }
  }, [id, open, attempt])
  if (!job && finished === attempt)
    return (
      <Notice
        tone="warning"
        title="Could not load this operation"
        action={
          <Button size="sm" variant="outline" onClick={() => retry(attempt + 1)}>
            Try again
          </Button>
        }
      />
    )
  if (!job) return <LoadingRows rows={2} />
  const stop = () =>
    confirm({
      title: "Stop creating the virtual machine?",
      description: (
        <>
          Stop the dashboard job for <strong className="wrap-anywhere">{job.target}</strong> on{" "}
          {providerName(job.kind.slice("vms.create.".length))}. Work already accepted by the
          provider can continue. Check for a machine, disks and ongoing charges before retrying.
        </>
      ),
      confirmLabel: "Stop job",
      action: async () => {
        await cancel()
        return "reported" as const
      },
    })
  return (
    <>
      <JobConsole job={job} lines={lines} onDismiss={dismiss} onCancel={stop} className="h-56" />
      {dialog}
    </>
  )
}
