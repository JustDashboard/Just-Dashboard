"use client"

import { useEffect, useState } from "react"
import { get } from "@/lib/api"
import type { DeploymentEnvironment, DeploymentPreview, DeploymentSummary } from "@/lib/types"
import { readProjectsAgain } from "@/hooks/use-projects"
import type { OtherEnvironment } from "@/components/docker/containers"

/**
 * The deployments' environments the fleet does not name, by id.
 *
 * The fleet is each project's production. A staging environment's
 * containers, and each pull request's preview's, carry an environment id of
 * their own, and no read names an environment by its id alone: what there is
 * lists one project's environments (`/deploy/{id}/environments`, production
 * and staging) and its previews (`/deploy/{id}/previews`). So for the ids
 * still unnamed, the projects are asked in turn, two at a time, until every
 * one is named. What is found is kept for the tab, since an environment never
 * changes project; a project asked in the last minute is not asked again. An
 * id nobody names (a project archived since, a reader Deploy refuses) keeps
 * its compose project's name.
 */
const named = new Map<number, OtherEnvironment>()
const askedAt = new Map<number, number>()
const ASKED_MS = 60_000
const AT_ONCE = 2

export function useOtherEnvironments(
  ids: number[],
  fleet: ReadonlyMap<number, DeploymentSummary>,
): ReadonlyMap<number, OtherEnvironment> {
  const key = ids.join(",")
  const [found, setFound] = useState<ReadonlyMap<number, OtherEnvironment>>(() => new Map(named))
  useEffect(() => {
    const wanted = key
      .split(",")
      .filter(Boolean)
      .map(Number)
      .filter((id) => !named.has(id))
    if (wanted.length === 0) return
    // A deployment made in another tab is not in the fleet this page holds.
    readProjectsAgain()
    if (fleet.size === 0) return
    const controller = new AbortController()
    void lookUp(wanted, [...fleet.values()], controller.signal).then((any) => {
      if (any && !controller.signal.aborted) setFound(new Map(named))
    })
    return () => controller.abort()
  }, [key, fleet])
  return found
}

/** Asks the projects for their other environments until `wanted` is named; whether any was. */
async function lookUp(wanted: number[], projects: DeploymentSummary[], signal: AbortSignal) {
  const missing = new Set(wanted)
  const queue = projects.filter((p) => Date.now() - (askedAt.get(p.id) ?? 0) >= ASKED_MS)
  let any = false
  const remember = (id: number, project: DeploymentSummary, name: string) => {
    named.set(id, { project, name })
    if (missing.delete(id)) any = true
  }
  let next = 0
  const worker = async () => {
    while (next < queue.length && missing.size > 0 && !signal.aborted) {
      const project = queue[next++]
      askedAt.set(project.id, Date.now())
      try {
        const environments = await get<DeploymentEnvironment[]>(
          `/deploy/${project.id}/environments`,
          undefined,
          signal,
        )
        for (const environment of environments) {
          if (environment.id !== project.environmentId) {
            remember(environment.id, project, environment.name)
          }
        }
        if (missing.size === 0) return
        const previews = await get<DeploymentPreview[]>(
          `/deploy/${project.id}/previews`,
          undefined,
          signal,
        )
        for (const preview of previews) {
          remember(preview.environmentId, project, `preview #${preview.number}`)
        }
      } catch {
        // Refused, gone, or the page left: this project names nothing, and
        // its containers keep the name they had.
        if (signal.aborted) askedAt.delete(project.id)
      }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return any
}
