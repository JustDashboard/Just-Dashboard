import { useEffect, useState } from "react"
import { createEditorDraftStore } from "@/lib/editor-drafts"
import type { GitConflict, GitStatus } from "@/lib/types"

// Drafts survive preview and route changes in memory. The unload guard must
// survive those changes too, until every repository draft is saved/discarded.
const dirtyRepositories = new Set<string>()
let listeningForReset = false

type Resolution = { version: string; content: string }
const resolutions = createEditorDraftStore<Map<string, Resolution>>()

function keep(repository: string, drafts: Map<string, Resolution>, owner: number) {
  if (drafts.size) resolutions.set(repository, drafts, owner)
  else resolutions.forget(repository, owner)
}

/** A new conflict in the same file must start from its own result. */
export function useConflictResult(repository: string, conflict: GitConflict) {
  const { file, version, result: original } = conflict
  const [owner] = useState(resolutions.generation)
  const [result, setResult] = useState(() => {
    const draft = resolutions.get(repository)?.get(file)
    return draft?.version === version ? draft.content : original
  })
  useEffect(() => {
    const held = resolutions.get(repository)
    if (result === original && !held?.has(file)) return
    const drafts = new Map(held)
    if (result === original) drafts.delete(file)
    else drafts.set(file, { version, content: result })
    keep(repository, drafts, owner)
  }, [repository, file, version, original, result, owner])

  // An acknowledgement can arrive after the reader reopened the file.
  function resolved() {
    const drafts = new Map(resolutions.get(repository))
    const draft = drafts.get(file)
    if (draft?.version !== version || draft.content !== result) return
    drafts.delete(file)
    keep(repository, drafts, owner)
  }
  return { result, setResult, resolved }
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (dirtyRepositories.size === 0) return
  event.preventDefault()
  event.returnValue = ""
}

export function guardGitDrafts(repository: string, dirty: boolean, status?: GitStatus) {
  // Aborting a merge or resolving it elsewhere can remove the editor altogether.
  const held = resolutions.get(repository)
  if (held && status?.repo?.path === repository) {
    const drafts = new Map(held)
    const unresolved = new Set(
      status.files.filter((row) => row.label === "conflicted").map((row) => row.path),
    )
    for (const file of drafts.keys()) if (!unresolved.has(file)) drafts.delete(file)
    if (drafts.size !== held.size) keep(repository, drafts, resolutions.generation())
  }
  if (!listeningForReset) {
    window.addEventListener("jd-working-state-cleared", () => {
      dirtyRepositories.clear()
      window.removeEventListener("beforeunload", beforeUnload)
    })
    listeningForReset = true
  }
  if (dirty) dirtyRepositories.add(repository)
  else dirtyRepositories.delete(repository)
  window.removeEventListener("beforeunload", beforeUnload)
  if (dirtyRepositories.size > 0) window.addEventListener("beforeunload", beforeUnload)
}
