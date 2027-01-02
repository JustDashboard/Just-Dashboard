/**
 * Whether this tab has had a conversation with the assistant, known without its code.
 *
 * The shell of every page keeps a place for the way back to one. The place asks this; the
 * conversations (`sessions.ts`) say it with the first of them, and hand over what ends them all.
 */

let endAll: (() => void) | undefined
const listeners = new Set<() => void>()

/**
 * The first conversation has begun, and this is what ends every one.
 *
 * A page begins it while it draws, which is no moment to have another part of the page draw
 * itself: whoever watches is told as soon as that is over.
 */
export function agentsBegan(end: () => void) {
  if (endAll) return
  endAll = end
  queueMicrotask(() => {
    for (const listener of listeners) listener()
  })
}

export const haveAgentsBegun = () => endAll !== undefined

export function watchAgentsBegin(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Ends every conversation there is, and does nothing in a tab that never had one. */
export const endAgents = () => endAll?.()
