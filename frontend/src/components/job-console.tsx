"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { CheckCircle, CrossCircle, Slash } from "@/components/icons"
import { notify } from "@/lib/toast"
import { ApiError, get, post } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { recentLabels } from "@/lib/recent-jobs"
import { cn } from "@/lib/utils"
import type { Job, JobLine } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { useSocket, type Envelope } from "@/hooks/use-socket"
import { Spinner } from "@/components/loading"
import { ConsoleView, type ConsoleState } from "@/components/console-view"
import { Tag } from "@/components/tag"
import { jobLineToTranscript } from "@/components/transcript-line"

/** A console watches by id. Only a separate, explicit action starts a job. */
export function useJobConsole(options?: { onSuccess?: () => void; recentJobs?: Job[] }) {
  const [job, setJob] = useState<Job | null>(null)
  const [lines, setLines] = useState<JobLine[]>([])
  // The highest sequence seen, kept in a ref because a reconnect must ask for
  // what it actually missed rather than for what the first render knew about.
  const lastSeq = useRef(0)
  // A slow read of an old transcript must not take over a newer console.
  const selection = useRef(0)
  // The status we last saw, so the running → succeeded edge can fire a
  // callback (a page refreshing its data) without the page watching `job` in
  // an effect. Held in a ref, and the callback too, so neither rebuilds the
  // socket.
  const lastStatus = useRef<Job["status"] | undefined>(undefined)
  const onSuccessRef = useRef(options?.onSuccess)
  useEffect(() => {
    onSuccessRef.current = options?.onSuccess
  })

  const onMessage = useCallback((envelope: Envelope) => {
    if (envelope.type === "output") {
      const batch = (envelope.data as JobLine[]).filter((l) => l.seq > lastSeq.current)
      if (batch.length === 0) return
      lastSeq.current = batch[batch.length - 1].seq
      setLines((prev) => {
        const next = [...prev, ...batch]
        // Bounded for the same reason the log panel is: an upgrade of two
        // hundred packages emits thousands of lines, and holding all of them
        // in React state makes the tab unusable long before it runs out of
        // memory. The server keeps its own buffer either way.
        return next.length > 4000 ? next.slice(next.length - 4000) : next
      })
    } else if (envelope.type === "job") {
      const next = envelope.data as Job
      // The edge into a finished run, however short — a job that goes
      // pending → succeeded with no observed running frame still counts.
      if (lastStatus.current !== "succeeded" && next.status === "succeeded") {
        onSuccessRef.current?.()
      }
      lastStatus.current = next.status
      setJob(next)
    }
  }, [])

  const running = job?.status === "running"
  useSocket(job ? `/jobs/${job.id}/stream` : "", {
    onMessage,
    query: () => ({ after: lastSeq.current || undefined }),
    enabled: Boolean(job) && Boolean(running),
  })

  /** Attaches to a job, replacing whatever was on screen. */
  const attach = useCallback((next: Job) => {
    selection.current++
    lastSeq.current = 0
    lastStatus.current = next.status
    setLines([])
    setJob(next)
  }, [])

  /** Re-opens a job that finished earlier, output and all. */
  const open = useCallback(async (id: string) => {
    const request = ++selection.current
    try {
      const res = await get<{ job: Job; lines: JobLine[] | null }>(
        `/jobs/${encodeURIComponent(id)}`,
      )
      if (selection.current !== request || res.job.id !== id) return
      const lines = res.lines ?? []
      lastSeq.current = lines.at(-1)?.seq ?? 0
      lastStatus.current = res.job.status
      setLines(lines.slice(-4000))
      setJob(res.job)
    } catch (err) {
      if (selection.current === request) notify.error("Could not open that operation", err)
    }
  }, [])

  const dismiss = useCallback(() => {
    selection.current++
    setJob(null)
    setLines([])
    lastSeq.current = 0
    lastStatus.current = undefined
  }, [])

  // A socket can remain down even while HTTP polls succeed. Only a new
  // list can trigger a check. Missing from the list is not proof of eviction,
  // especially when a POST and an older list response cross on the wire.
  const recent = options?.recentJobs
  const previous = useRef(recent)
  useEffect(() => {
    if (previous.current === recent) return
    previous.current = recent
    if (!recent || !job || job.status !== "running") return
    const id = job.id
    if (recent.some((row) => row.id === id && row.status === "running")) return
    const request = selection.current
    void get<{ job: Job; lines: JobLine[] | null }>(`/jobs/${encodeURIComponent(id)}`)
      .then((res) => {
        if (selection.current !== request || lastStatus.current !== "running") return
        if (res.job.id !== id || res.job.status === "running") return
        const next = res.lines ?? []
        lastSeq.current = next.at(-1)?.seq ?? 0
        lastStatus.current = res.job.status
        setLines(next.slice(-4000))
        setJob(res.job)
      })
      .catch((err) => {
        if (selection.current !== request || lastStatus.current !== "running") return
        if (err instanceof ApiError && err.status === 404) {
          dismiss()
          notify.error("This operation is no longer in the job history", err)
        }
      })
  }, [dismiss, job, recent])

  const cancel = useCallback(async () => {
    if (!job) return
    try {
      await post(`/jobs/${job.id}/cancel`, {})
    } catch (err) {
      notify.error("Could not stop it", err)
    }
  }, [job])

  return { job, lines, attach, open, dismiss, cancel, running: Boolean(running) }
}

/** A job's status as the console's state. */
const JOB_STATE: Record<Job["status"], ConsoleState> = {
  running: "running",
  succeeded: "ok",
  failed: "failed",
  cancelled: "cancelled",
}

/**
 * A job's console (`ConsoleView`): its lines numbered from the job's own
 * sequence (`jobLineToTranscript`), its state as a word, Stop for a reader
 * the job's route would let start it, and a note while it runs that closing
 * the page does not stop it — the recent list beside it is the way back. On
 * a phone the note is left off, so the job's name has the head's one row.
 */
export function JobConsole({
  job,
  lines,
  onDismiss,
  onCancel,
  className,
}: {
  job: Job | null
  lines: JobLine[]
  onDismiss?: () => void
  onCancel?: () => void
  className?: string
}) {
  const { can } = useAuth()
  const shown = useMemo(
    () => lines.map((line) => ({ key: line.seq, line: jobLineToTranscript(line) })),
    [lines],
  )
  if (!job) return null
  // A status this console does not know — a newer server's, or an answer
  // that was not a job — is drawn as the old icon drew it: not running.
  const state = JOB_STATE[job.status] ?? "failed"
  const running = state === "running"
  return (
    <ConsoleView
      title={job.title}
      state={state}
      detail={!running && job.endedAt ? relativeTime(job.endedAt) : undefined}
      note={running ? <Tag>Keeps running if you leave</Tag> : undefined}
      lines={shown}
      // The buffer is bounded at both ends, so a very long run is truncated
      // and says so rather than quietly showing a middle.
      dropped={job.lines - lines.length}
      error={job.error}
      onCancel={onCancel && (!job.capability || can(job.capability)) ? onCancel : undefined}
      onDismiss={onDismiss}
      className={className}
    />
  )
}

function JobIcon({ status }: { status: Job["status"] }) {
  if (status === "running") return <Spinner className="size-3.5 text-muted-foreground" />
  if (status === "succeeded") return <CheckCircle className="size-3.5 text-success" />
  if (status === "cancelled") return <Slash className="size-3.5 text-muted-foreground" />
  return <CrossCircle className="size-3.5 text-destructive" />
}

/**
 * The operations that have run recently, so one started before lunch can be
 * read after it.
 *
 * A job outliving its console is only useful if there is a way back to it.
 */
export function RecentJobs({
  kinds,
  label,
  onOpen,
  className,
}: {
  /** Only these kinds, so the Proxy page does not list package upgrades. */
  kinds: string[]
  label?: (job: Job) => string
  onOpen: (id: string) => void
  className?: string
}) {
  const key = kinds.join(",")
  // Keyed, so the page's own reading of the job list and this one are one
  // request: the certificates page ran two five-second loops over `/jobs`.
  // A failed read keeps the last list, as the loop this replaced did.
  const all = usePoll<Job[]>((signal) => get<Job[]>("/jobs/", undefined, signal), 5000, [], {
    key: "/jobs",
  }).data
  const jobs = useMemo(() => {
    const wanted = key.split(",")
    return (Array.isArray(all) ? all : []).filter((j) => wanted.some((k) => j.kind.startsWith(k)))
  }, [all, key])

  if (jobs.length === 0) return null
  const shown = jobs.slice(0, 6)
  const labels = recentLabels(label ? shown.map((job) => ({ ...job, target: label(job) })) : shown)

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <span className="eyebrow">recent</span>
      {shown.map((job, i) => (
        <button
          type="button"
          key={job.id}
          onClick={() => onOpen(job.id)}
          title={`${job.title} · ${job.status}${job.startedBy ? ` · started by ${job.startedBy}` : ""}`}
          className={cn(
            "flex max-w-56 items-center gap-1.5 rounded-full border border-transparent bg-control px-2.5 py-1 text-hint transition-colors hover:bg-control-hover",
            job.status === "failed" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          <JobIcon status={job.status} />
          <span className="truncate">{labels[i]}</span>
        </button>
      ))}
    </div>
  )
}
