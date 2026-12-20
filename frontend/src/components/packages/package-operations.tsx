"use client"

import { useMemo } from "react"
import { Clock } from "@/components/icons"
import { JobConsole } from "@/components/job-console"
import type { VerbSpec } from "@/components/verbs"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import type { Job, JobLine } from "@/lib/types"

// Refresh and upgrade jobs use the executable for their target, and include
// it in their title. Only install and removal targets are package names.
function operationName(job: Job) {
  switch (job.kind) {
    case "packages.refresh":
      return "Refresh package index"
    case "updates.apply":
      return job.title.startsWith("Installing security")
        ? "Install security updates"
        : "Upgrade packages"
    case "packages.install":
    case "packages.remove":
      return job.title
    default:
      return "Package operation"
  }
}

/** Keep the way back to a detached operation, including one started by a hub. */
export function usePackageOperations(open: (id: string) => void): VerbSpec[] {
  const { data } = usePoll((signal) => get<Job[]>("/jobs/", undefined, signal), 5000, [], {
    key: "/jobs",
  })
  const jobs = (Array.isArray(data) ? data : [])
    .filter((job) => job.kind.startsWith("packages.") || job.kind.startsWith("updates."))
    .slice(0, 6)
  if (!jobs.length) return []
  return [
    {
      key: "operations",
      label: "Operations",
      icon: Clock,
      submenu: jobs.map((job) => ({
        key: job.id,
        label: [operationName(job), job.status, job.startedBy, relativeTime(job.startedAt)]
          .filter(Boolean)
          .join(" · "),
        icon: Clock,
        run: () => open(job.id),
      })),
    },
  ]
}

// The runner echoes its invocation as a status line, also on reattachment.
// Preserve package output and sequence numbers without counting hidden lines
// as lost output or repeating the executable in the failure heading.
export function PackageConsole({ job, lines, ...props }: React.ComponentProps<typeof JobConsole>) {
  const output = useMemo(() => lines.flatMap(packageOutput), [lines])
  if (!job) return null
  return (
    <JobConsole
      {...props}
      lines={output}
      job={{
        ...job,
        title: operationName(job),
        lines: job.lines - (lines.length - output.length),
        error: job.error
          ?.replace(/\S+ exited (\d+).*$/, "Operation failed with exit code $1.")
          .replace(/\bapt-get\b/g, "the package manager"),
      }}
    />
  )
}

function packageOutput(line: JobLine): JobLine[] {
  if (line.stream === "status" && line.text.startsWith("$ ")) return []
  if (line.stream === "status" && line.text.includes("dpkg --configure")) {
    return [{ ...line, text: "Finishing an interrupted package operation first." }]
  }
  return [line]
}
