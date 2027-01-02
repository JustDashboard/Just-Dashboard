"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Fact } from "@/components/fact-line"
import { JobConsole, RecentJobs, useJobConsole } from "@/components/job-console"
import { COMPOSE_PARTICIPLE, type ComposeActionKey } from "@/components/docker/stack-state"
import type { RunCompose } from "@/components/docker/stack-service-verbs"
import { useJobs } from "@/hooks/use-jobs"
import { post } from "@/lib/api"
import type { Job } from "@/lib/types"
import { useSessionState } from "@/lib/view-state"

export const checkingStacks = "Waiting for Docker to confirm the current stacks."
export const stacksUnavailable = "Docker could not confirm the current stacks."
const checkingJobs = "Waiting for Docker to confirm running jobs."
const jobsUnavailable = "Docker could not confirm running jobs."
const compact: Record<string, string> = {
  [checkingStacks]: "Checking stacks…",
  [stacksUnavailable]: "Stacks unavailable",
  [checkingJobs]: "Checking jobs…",
  [jobsUnavailable]: "Jobs unavailable",
}

/** Use the existing facts line so a command cannot move under a finger as it becomes available. */
export function useComposeWait(reason?: string) {
  // A remembered page can already be waiting on its first render. Clear the
  // timer between reads, but keep the message when a slow read fails.
  const waiting = Boolean(reason)
  const [show, setShow] = useState(false)
  if (!waiting && show) setShow(false)
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setShow(true), 500)
    return () => window.clearTimeout(timer)
  }, [waiting])
  return show && reason ? (
    <Fact role="status" aria-label={reason} className="order-first">
      <span className="sm:hidden">{compact[reason] ?? reason}</span>
      <span className="max-sm:hidden">{reason}</span>
    </Fact>
  ) : null
}

/** A list press, another tab and this page all hold the same project. */
export function useRunningCompose(admin: boolean) {
  const { data, refresh, loading, error } = useJobs(admin)
  const jobs = useMemo(
    () =>
      admin && Array.isArray(data)
        ? data.filter((job) => job.kind.startsWith("docker.compose."))
        : [],
    [admin, data],
  )
  // A remembered running job still holds its own stack. An old idle list
  // cannot say a project is free after a command started in another tab.
  const waiting = !admin
    ? undefined
    : error || (!loading && !Array.isArray(data))
      ? jobsUnavailable
      : loading
        ? checkingJobs
        : undefined
  return { jobs, refresh, waiting }
}

/**
 * Only run() can submit a command. The tab remembers just the id, and
 * reopens it only if the server still lists it under this exact project.
 * A live run takes precedence over the transcript the reader left open.
 */
export function useComposeJobs(name: string, admin: boolean, onEnd: (job: Job) => void) {
  const prefix = `docker.compose.${name}.`
  const { jobs, refresh, waiting } = useRunningCompose(admin)
  const { job, lines, open, attach, dismiss, cancel, running } = useJobConsole({ recentJobs: jobs })
  const [selected, select] = useSessionState(`docker.stack.${name}.job`, "")
  const [starting, setStarting] = useState<{ service?: string; label: string }>()
  const sending = useRef(false)
  const watching = useRef("")
  const opened = useRef("")
  const [dismissed, setDismissed] = useState("")
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const recent = jobs.filter((j) => j.target === name && j.kind.startsWith(prefix))
  const active = recent.find(
    (j) => j.status === "running" && j.id !== dismissed && (j.id !== job?.id || running),
  )
  const remembered = recent.find((j) => j.id === selected)
  const end = useRef(onEnd)
  useEffect(() => {
    end.current = onEnd
  })

  useEffect(() => {
    if (!admin || sending.current) return
    if (job?.status === "running") {
      watching.current = job.id
      return
    }
    if (job && watching.current === job.id) {
      watching.current = ""
      refresh()
      end.current(job)
      return
    }
    if (active && active.id !== job?.id) {
      watching.current = active.id
      select(active.id)
      attach(active)
    } else if (!job && remembered && remembered.id !== opened.current) {
      opened.current = remembered.id
      void open(remembered.id)
    }
  }, [active, admin, attach, job, open, refresh, remembered, select])

  const run = useCallback<RunCompose>(
    async (action, opts = {}) => {
      if (sending.current || running || active) throw new Error("Compose is already running")
      if (waiting) throw new Error(waiting)
      sending.current = true
      setStarting({ service: opts.service, label: COMPOSE_PARTICIPLE[action] })
      try {
        const next = await post<Job>(
          `/docker/stacks/${encodeURIComponent(name)}/${action}`,
          undefined,
          {
            query: { async: true, service: opts.service },
            confirm: opts.confirmPhrase,
          },
        )
        if (!next?.id || next.kind !== prefix + action || next.target !== name) {
          throw new Error("Check the stack before trying again. The server did not return a job.")
        }
        if (!mounted.current) return
        watching.current = next.id
        select(next.id)
        attach(next)
      } finally {
        sending.current = false
        setStarting(undefined)
        // A lost POST reply may still have started the job. Only read here.
        refresh()
      }
    },
    [active, attach, name, prefix, refresh, running, select, waiting],
  )

  const busy = Boolean(starting || running || active || waiting)
  const current = running ? job : active
  const action = current?.kind.slice(prefix.length) as ComposeActionKey
  const pending =
    starting ??
    (current
      ? {
          label: COMPOSE_PARTICIPLE[action] ?? "Running Compose",
          service: current.title.split(" · ").at(-1)?.split(" ")[1],
        }
      : undefined)
  return {
    run,
    pending,
    busy,
    waiting,
    console: admin && (
      <>
        <JobConsole
          key={job?.id}
          job={job}
          lines={lines}
          onCancel={cancel}
          onDismiss={() => {
            setDismissed(job?.id ?? "")
            select("")
            dismiss()
          }}
        />
        {!busy && (
          <RecentJobs
            kinds={[prefix]}
            label={(j) => j.title.split(" · ").at(-1) ?? j.title}
            onOpen={(id) => {
              opened.current = id
              select(id)
              void open(id)
            }}
          />
        )}
      </>
    ),
  }
}
