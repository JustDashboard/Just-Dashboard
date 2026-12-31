"use client"

import { useLayoutEffect, useId, useSyncExternalStore } from "react"

/**
 * A page that needs all of a phone's screen says so while it is on it, and the
 * tab bar steps aside. The pages known by their address are in
 * `components/shell/phone-tabs.ts`; a flow is known only by how it is drawn, so
 * `Page` says it (`register="flow"`). Its header has the way back.
 */
const holders = new Set<string>()
const listeners = new Set<() => void>()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function hold(id: string, held: boolean) {
  if (held) holders.add(id)
  else holders.delete(id)
  for (const listener of listeners) listener()
}

export function WholeScreen() {
  const id = useId()
  useLayoutEffect(() => {
    hold(id, true)
    return () => hold(id, false)
  }, [id])
  return null
}

export function useWholeScreenHeld() {
  return useSyncExternalStore(
    subscribe,
    () => holders.size > 0,
    () => false,
  )
}
