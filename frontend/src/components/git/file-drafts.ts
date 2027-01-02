import type { FileContent } from "@/lib/types"

export type GitFileDraft = {
  content: string
  original: FileContent
  reviewing?: boolean
  // The write belongs to this path even when another preview replaces its editor.
  saving?: Promise<FileContent>
}

export type GitFileDrafts = Record<string, GitFileDraft>

export function updateFileDraft(
  drafts: GitFileDrafts,
  path: string,
  update: (current?: GitFileDraft) => GitFileDraft | undefined,
) {
  const draft = update(drafts[path])
  if (draft === drafts[path]) return drafts
  const next = { ...drafts }
  if (draft) next[path] = draft
  else delete next[path]
  return next
}

/** Undo during a write is an edit against the contents about to land. */
export function editFileDraft(
  current: GitFileDraft | undefined,
  file: FileContent,
  content: string,
) {
  if (!current?.saving && content === file.content) return undefined
  return { content, original: file, saving: current?.saving }
}

/** Only the exact draft that requested a disk read can accept its revision or be discarded. */
export function settleFileRead(
  current: GitFileDraft | undefined,
  requested: GitFileDraft | undefined,
  file: FileContent,
  discard: boolean,
): GitFileDraft | undefined {
  if (!current || current !== requested || current.saving) return current
  if (discard || current.content === file.content) return undefined
  return { content: current.content, original: file, reviewing: true }
}

/** Never apply a late response to a replacement draft or a different account. */
export function settleFileDraft(
  current: GitFileDraft | undefined,
  write: Promise<FileContent>,
  saved?: FileContent,
): GitFileDraft | undefined {
  if (current?.saving !== write) return current
  const original = saved ?? current.original
  if (current.content === original.content) return undefined
  return { content: current.content, original, reviewing: current.reviewing }
}
