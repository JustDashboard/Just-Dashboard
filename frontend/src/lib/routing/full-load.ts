import { writes } from "@/lib/in-turn"

/**
 * Whether this tab can be loaded anew without taking something away.
 *
 * In a tab that outlived an update the next link loads its page from the server
 * (`components/link.tsx`), because the code the tab holds belongs to the build before. Everything
 * the tab keeps in memory goes with that: a remote desktop somebody is signed in to, an answer the
 * assistant is still giving, a password typed and not yet saved. A page that was merely opened is
 * not worth any of them. So the link goes on inside the app while one is there, as it did before,
 * and a later one loads the page.
 *
 * What the browser would stop and ask about ("Leave site?") is asked of the same listeners and
 * needs nothing here. This is for what outlives its page, or is lost without a question.
 */

const holds = new Set<() => boolean>()

/** Something only this tab has; `held` says at a press whether it is there. Returns what ends it. */
export function holdTab(held: () => boolean): () => void {
  holds.add(held)
  return () => {
    holds.delete(held)
  }
}

/** Whether the page's own guards would have the browser ask before it leaves. */
function asksFirst() {
  const leaving = new Event("beforeunload", { cancelable: true })
  return !window.dispatchEvent(leaving)
}

export const tabIsHeld = () => writes.out() || [...holds].some((held) => held()) || asksFirst()
