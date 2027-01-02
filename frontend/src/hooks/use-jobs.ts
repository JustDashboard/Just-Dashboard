"use client"

import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import type { Job } from "@/lib/types"

/** A write refreshing the list doesn't mean a job finished or released its lock. */
export function useJobs(enabled = true) {
  return usePoll((signal) => get<Job[]>("/jobs/", undefined, signal), 5000, [], {
    enabled,
    key: "/jobs/",
    retainOnChange: true,
  })
}
