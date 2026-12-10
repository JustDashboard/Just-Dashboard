"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import type { Container, VolumeDetail } from "@/lib/types"
import { useProjects } from "@/hooks/use-projects"
import { byEnvironment } from "@/components/docker/containers"
import { useContainerOwners } from "@/components/docker/use-container-owners"
import {
  VOLUME_OWNERS_WAIT_MS,
  volumeOwner,
  type VolumeOwner,
  type VolumeOwnerContext,
} from "@/components/docker/volumes"

/**
 * Whether a remembered holder is still to be told from the containers
 * socket, which alone says some volumes' owners: the dashboard run under
 * another compose project's name, a single container's deployment. Until
 * its first frame (`framed`), its close, or `VOLUME_OWNERS_WAIT_MS`, a list
 * narrowed to such a holder waits in its ghosts rather than showing every
 * volume and narrowing a moment later. `onClose` is the socket's: a socket
 * refused or dropped before its first frame will not say, and nobody waits
 * on it. Closed by the page itself as it goes, it is not that.
 */
export function useOwnersWait(holder: string, framed: boolean) {
  const [closed, setClosed] = useState(false)
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), VOLUME_OWNERS_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])
  const onClose = useCallback(({ byUs }: { byUs: boolean }) => {
    if (!byUs) setClosed(true)
  }, [])
  return { pending: holder !== "" && !framed && !closed && !waited, onClose }
}

/**
 * Whose each volume is, as the Volumes list names it and its holder menu
 * groups it (`volumeOwner`): read off the containers that mount it the way
 * the Containers list reads them (`useContainerOwners`), so a deployment's
 * volume is named by its project rather than the `jd-e12` it was made under,
 * and a stack's that nothing runs any more by the fleet.
 *
 * The containers are the socket's. Before its first frame a compose
 * deployment's volume is still told by its project's `jd-e<id>` name, but a
 * single container's deployment reads as that container, and the dashboard
 * run under another compose project's name as that project (`useOwnersWait`).
 */
export function useVolumeOwners(containers: Container[]) {
  const { own, ownerFor, others } = useContainerOwners(containers)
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
      others,
      own,
    }),
    [byId, ownerFor, environments, others, own],
  )
  return useCallback((volume: VolumeDetail): VolumeOwner => volumeOwner(volume, context), [context])
}
