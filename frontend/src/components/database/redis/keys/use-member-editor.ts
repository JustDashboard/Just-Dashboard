"use client"

import { useState } from "react"
import { errorMessage } from "@/lib/api"
import type { MembersQuery } from "../api"
import { bytesId } from "../bytes"
import type { RedisBytes } from "../types"
import type { KeyEditorProps } from "./key-pane"
import { matchOf } from "./editor-parts"
import { useMembers } from "./members"

export type CellDraft = { text: string; busy?: boolean; error?: string }
export type CellEditor = { draft: CellDraft | null; change: (next: CellDraft | null) => void }

/**
 * A scan wins over the order or score range. A dismissal keeps the draft
 * with this key. Only Cancel and a completed write discard it. The editor
 * supplies the actual command and can pause before a replacement.
 */
export function useMemberEditor<Draft>(
  { redis, name, epoch, onChanged }: KeyEditorProps,
  order: MembersQuery = {},
) {
  const [filter, setFilter] = useState("")
  const match = matchOf(filter)
  const members = useMembers(redis.target, name, match ? { match } : order, epoch)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  // A virtualised row can unmount while its value is being edited. Keep
  // that draft with the key and its exact field or member, never a row index.
  const [cells, setCells] = useState<ReadonlyMap<string, CellDraft>>(() => new Map())
  function cell(identity: RedisBytes): CellEditor {
    const id = bytesId(identity)
    return {
      draft: cells.get(id) ?? null,
      change: (next) =>
        setCells((current) => {
          const updated = new Map(current)
          if (next) updated.set(id, next)
          else updated.delete(id)
          return updated
        }),
    }
  }

  function edit(next: Draft) {
    setDraft(next)
    setError("")
    setOpen(true)
  }
  function cancel() {
    setDraft(null)
    setOpen(false)
  }
  async function submit(write: (value: Draft) => Promise<void | false>) {
    if (draft === null || !redis.canWrite || busy) return
    setBusy(true)
    setError("")
    try {
      if ((await write(draft)) === false) return
      cancel()
      onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return {
    filter,
    setFilter,
    match,
    members,
    cell,
    draft,
    setDraft,
    edit,
    submit,
    dialog: { name, db: redis.db, open, onOpenChange: setOpen, onCancel: cancel, busy, error },
  }
}
