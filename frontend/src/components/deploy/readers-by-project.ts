/** A project appears once even when several environments read a shared value or secret store. */
export function readersByProject<T extends { projectId: number; projectName: string }>(
  uses: readonly T[],
) {
  const projects = new Map<number, { projectId: number; projectName: string; uses: T[] }>()
  for (const use of uses) {
    const entry = projects.get(use.projectId) ?? {
      projectId: use.projectId,
      projectName: use.projectName,
      uses: [],
    }
    entry.uses.push(use)
    projects.set(use.projectId, entry)
  }
  return [...projects.values()]
}
