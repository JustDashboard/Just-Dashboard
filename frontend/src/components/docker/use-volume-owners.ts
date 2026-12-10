"use client"

import { useCallback, useMemo } from "react"
import type { Container, VolumeDetail } from "@/lib/types"
import { useProjects } from "@/hooks/use-projects"
import { byEnvironment } from "@/components/docker/containers"
import { useContainerOwners } from "@/components/docker/use-container-owners"
import { volumeOwner, type VolumeOwner, type VolumeOwnerContext } from "@/components/docker/volumes"

/**
 * Whose each volume is, as the Volumes list names it and its holder menu
 * groups it (`volumeOwner`): read off the containers that mount it the way
 * the Containers list reads them (`useContainerOwners`), so a deployment's
 * volume is named by its project rather than the `jd-e12` it was made under,
 * and a stack's that nothing runs any more by the fleet.
 *
 * The containers are the socket's: before its first frame nobody is known to
 * own anything, and a deployment's volume reads as its compose project's.
 */
export function useVolumeOwners(containers: Container[]) {
  const { own, ownerFor } = useContainerOwners(containers)
  const fleet = useProjects()
  const environments = useMemo(() => byEnvironment(fleet), [fleet])
  const byId = useMemo(() => new Map(containers.map((c) => [c.id, c])), [containers])
  const context = useMemo<VolumeOwnerContext>(
    () => ({
      ownerOfContainer: (id) => {
        const container = byId.get(id)
        return container ? ownerFor(container) : undefined
      },
      environments,
      own,
    }),
    [byId, ownerFor, environments, own],
  )
  return useCallback((volume: VolumeDetail): VolumeOwner => volumeOwner(volume, context), [context])
}
