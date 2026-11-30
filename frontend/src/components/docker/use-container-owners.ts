"use client"

import { useCallback, useMemo } from "react"
import type { Container } from "@/lib/types"
import { useProjects } from "@/hooks/use-projects"
import {
  byEnvironment,
  dashboardProjects,
  ownerOf,
  unnamedEnvironments,
  type ContainerOwner,
} from "@/components/docker/containers"
import { useOtherEnvironments } from "@/components/docker/use-other-environments"

/**
 * Who each container belongs to, as the Containers list and the rail beside a
 * container both say it, so the two cannot name one project two ways.
 *
 * A deployment's containers are labelled with its environment, and the fleet
 * says which project's production that is; a staging or preview environment
 * is looked up from its project (`useOtherEnvironments`); a reader Deploy
 * refuses keeps the compose name or the environment's number. The
 * dashboard's own are read from what runs it, whatever its project is called
 * (`dashboardProjects`).
 */
export function useContainerOwners(containers: Container[]) {
  const fleet = useProjects()
  const environments = useMemo(() => byEnvironment(fleet), [fleet])
  const unnamed = useMemo(
    () => unnamedEnvironments(containers, environments),
    [containers, environments],
  )
  const others = useOtherEnvironments(unnamed, fleet)
  const own = useMemo(() => dashboardProjects(containers), [containers])
  const owners = useMemo(
    () => new Map(containers.map((c) => [c.id, ownerOf(c, environments, { own, others })])),
    [containers, environments, own, others],
  )
  const ownerFor = useCallback(
    (c: Container): ContainerOwner => owners.get(c.id) ?? ownerOf(c, environments, { own, others }),
    [owners, environments, own, others],
  )
  return { own, ownerFor }
}
