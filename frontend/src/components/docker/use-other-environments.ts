"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useReadSession } from "@/hooks/use-auth"
import { answers } from "@/lib/answers"
import { get } from "@/lib/api"
import type { DeploymentEnvironment, DeploymentPreview, DeploymentSummary } from "@/lib/types"
import { readProjectsAgain } from "@/hooks/use-projects"
import { onWorkingStateCleared } from "@/lib/view-state"
import type { OtherEnvironment, UnnamedEnvironment } from "@/components/docker/containers"
import {
  createTabMemory,
  failedAnswer,
  forgetTab,
  noteAnswer,
  planWalk,
  rememberName,
  readTime,
  type WalkRead,
} from "@/components/docker/environment-walk"

/**
 * The deployments' environments the fleet does not name, by id.
 *
 * The fleet is each project's production. A staging environment's
 * containers, and each pull request's preview's, carry an environment id of
 * their own, which is looked up from the projects (`environment-walk.ts`:
 * which project is asked about which id, paced, and asked again when its read
 * failed). What is found is kept for the tab, since an environment never
 * changes project, and drawn with the project's summary as the fleet has it
 * now, so a renamed project is renamed here too; once the fleet has
 * answered, a name whose project it no longer holds is not drawn. An id
 * nobody names (a project archived since, a reader Deploy refuses) keeps its
 * compose project's name.
 */
const tab = createTabMemory()
const named = tab.named

/** The tab's memory, for the test that holds its forgetting at sign-out. */
export const otherEnvironmentsTab = tab
const AT_ONCE = 2

// Signing out keeps nothing of the account for the next one in the tab: the
// names came from projects that account may not read, and what it was
// refused is no answer for an account that may.
onWorkingStateCleared(() => forgetTab(tab))
answers.onDropped((_, session) => {
  if (session) forgetTab(tab)
})

export function useOtherEnvironments(
  wanted: UnnamedEnvironment[],
  fleet: ReadonlyMap<number, DeploymentSummary>,
): ReadonlyMap<number, OtherEnvironment> {
  const session = useReadSession()
  const key = wanted.map(({ id, preview }) => `${id}${preview ? "p" : ""}`).join(",")
  // Bumped when a walk names something, and when a failed read's minute is up.
  const [version, setVersion] = useState(0)
  const [wake, setWake] = useState(0)
  // The ids last asked the fleet about: a wake or a fleet that arrived asks
  // the projects, not the fleet, again.
  const asked = useRef("")
  useEffect(() => {
    if (session.aborted) return
    const ids = key
      .split(",")
      .filter(Boolean)
      .map((each) => ({ id: Number.parseInt(each, 10), preview: each.endsWith("p") }))
      .filter(({ id }) => !named.has(id))
    if (ids.length === 0) return
    // A deployment made in another tab is not in the fleet this page holds.
    if (asked.current !== key) {
      asked.current = key
      readProjectsAgain()
    }
    if (fleet.size === 0) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, session])
    let timer: ReturnType<typeof setTimeout> | undefined
    const projects = [...fleet.values()]
    void (async () => {
      const { reads } = planWalk(ids, projects, tab, Date.now())
      if (reads.length > 0 && (await walk(reads, signal))) setVersion((v) => v + 1)
      if (signal.aborted) return
      const rest = ids.filter(({ id }) => !named.has(id))
      const { wakeAt } = planWalk(rest, projects, tab, Date.now())
      if (wakeAt !== undefined) {
        timer = setTimeout(() => setWake((w) => w + 1), Math.max(0, wakeAt - Date.now()))
      }
    })()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [key, fleet, wake, session])
  return useMemo(() => {
    void version
    const out = new Map<number, OtherEnvironment>()
    if (session.aborted) return out
    for (const [id, each] of named) {
      const project = fleet.get(each.projectId)
      // Archived since, or not this account's to read.
      if (!project && fleet.size > 0) continue
      out.set(id, { project: project ?? each.project, name: each.name })
    }
    return out
  }, [version, fleet, session])
}

/** Makes the reads, `AT_ONCE` at a time and paced, until what they were for is named; whether any was. */
async function walk(reads: WalkRead[], signal: AbortSignal) {
  const missing = new Set(reads.flatMap((read) => read.ids))
  const start = Date.now()
  let sent = 0
  let next = 0
  let any = false
  // Whose walk this is: a sign-out while it runs leaves its answers unwritten.
  const generation = tab.generation
  const remember = (id: number, project: DeploymentSummary, name: string) => {
    if (!rememberName(tab, generation, id, { projectId: project.id, project, name })) return
    if (missing.delete(id)) any = true
  }
  const worker = async () => {
    // A sign-out while it runs ends it too: what it would ask is not the next account's.
    while (
      next < reads.length &&
      missing.size > 0 &&
      !signal.aborted &&
      tab.generation === generation
    ) {
      const read = reads[next++]
      // Named by an earlier read already, which a project's environments often are.
      const ids = read.ids.filter((id) => missing.has(id))
      if (ids.length === 0) continue
      await sleep(readTime(sent++, start) - Date.now(), signal)
      if (signal.aborted || tab.generation !== generation) return
      const thisRead = { ...read, ids }
      const { project } = read
      try {
        const found = new Set<number>()
        if (read.read === "environments") {
          const environments = await get<DeploymentEnvironment[]>(
            `/deploy/${project.id}/environments`,
            undefined,
            signal,
          )
          for (const environment of environments) {
            if (environment.id === project.environmentId) continue
            remember(environment.id, project, environment.name)
            found.add(environment.id)
          }
        } else {
          const previews = await get<DeploymentPreview[]>(
            `/deploy/${project.id}/previews`,
            undefined,
            signal,
          )
          for (const preview of previews) {
            remember(preview.environmentId, project, `preview #${preview.number}`)
            found.add(preview.environmentId)
          }
        }
        noteAnswer(tab, thisRead, { named: found }, Date.now(), generation)
      } catch (error) {
        // The page left, or the session did (`failedAnswer`): nothing was
        // learnt, and the next visit asks again.
        const answer = signal.aborted ? undefined : failedAnswer(error)
        if (answer === undefined) return
        noteAnswer(tab, thisRead, answer, Date.now(), generation)
      }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return any
}

function sleep(ms: number, signal: AbortSignal) {
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}
