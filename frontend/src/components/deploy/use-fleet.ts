"use client"

import { get } from "@/lib/api"
import { usePoll } from "@/hooks/use-poll"
import type { DeploymentFleet, DeploymentSummary } from "@/lib/types"

/**
 * This server's projects, for the section pages that name them: asked once a
 * minute, and an empty list until the fleet answers or if it cannot be read.
 */
export function useFleet(): { projects: DeploymentSummary[] } {
  const fleet = usePoll(
    (signal) => get<DeploymentFleet>("/deploy/", { view: "fleet" }, signal),
    60000,
    [],
  )
  return { projects: fleet.data?.deployments ?? EMPTY }
}

const EMPTY: DeploymentSummary[] = []
