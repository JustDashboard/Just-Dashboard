"use client"

import { useState } from "react"
import { sameRows } from "@/lib/edits"

/** The key a row will have that is put in now. */
export const nextKey = (keys: number[]) => Math.max(-1, ...keys) + 1

/**
 * A key for each row of a list that has none of its own, which stays with the row while it is edited
 * and where the list comes back in another order.
 *
 * The server sorts some lists as it saves them. A row that is keyed by its place, or a form that is
 * open for the third of them, is then another row from one key press to the next, and what is typed
 * goes on in that one.
 */
export function useRowKeys(rows: unknown[]): number[] {
  const [held, setHeld] = useState(() => ({ rows, keys: rows.map((_, at) => at) }))
  if (held.rows === rows) return held.keys
  const keys = rows.map(() => -1)
  sameRows(held.rows, rows).forEach((at, place) => {
    if (at >= 0) keys[at] = held.keys[place]
  })
  let next = nextKey(held.keys)
  const all = { rows, keys: keys.map((key) => (key < 0 ? next++ : key)) }
  setHeld(all)
  return all.keys
}
