"use client"

import { useState } from "react"
import { sameRows } from "@/lib/edits"

/**
 * A key for each row of a list that has none of its own, which stays with the row while it is edited
 * and where the list comes back in another order.
 *
 * The server sorts some lists as it saves them. A row that is keyed by its place, or a form that is
 * open for the third of them, is then another row from one key press to the next, and what is typed
 * goes on in that one.
 *
 * `next` is the key a row will have that is put in now. None comes round again: what was noted of a
 * row that is gone must not be true of the one put in after it.
 */
export function useRowKeys(rows: unknown[]): { keys: number[]; next: number } {
  const [held, setHeld] = useState(() => ({
    rows,
    keys: rows.map((_, at) => at),
    next: rows.length,
  }))
  if (held.rows === rows) return held
  const keys = rows.map(() => -1)
  sameRows(held.rows, rows).forEach((at, place) => {
    if (at >= 0) keys[at] = held.keys[place]
  })
  let { next } = held
  const all = { rows, keys: keys.map((key) => (key < 0 ? next++ : key)), next }
  setHeld(all)
  return all
}
