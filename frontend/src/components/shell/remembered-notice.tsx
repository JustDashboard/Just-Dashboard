"use client"

import { useEffect } from "react"
import { SAY_AFTER_MS, useAwaitedReadings, type Awaited } from "@/lib/remembered"
import { failureReason, notify } from "@/lib/toast"
import { agoFrom } from "@/components/stale"

/**
 * Says how old a page is when it stands on what it remembers and the server is slow to answer.
 *
 * A page opened again draws its last readings while it asks for new ones. Nearly always the new
 * ones are there before anything could be said; when they are not, a figure from ten minutes ago
 * must not be read as one from now. It goes by itself when the answers land.
 *
 * A request that failed is said at once, with its reason: the page draws its failures where it has
 * nothing to draw, and here it has something.
 */
export function RememberedNotice() {
  const awaited = useAwaitedReadings()
  useEffect(() => {
    if (!awaited) return
    let said: string | number | undefined
    const say = () => {
      const { title, description, failed } = noticeOf(awaited, Date.now())
      said = notify[failed ? "warning" : "info"](title, { description, duration: Infinity })
    }
    const timer = setTimeout(say, awaited.failure === undefined ? SAY_AFTER_MS : 0)
    return () => {
      clearTimeout(timer)
      if (said !== undefined) notify.dismiss(said)
    }
  }, [awaited])
  return null
}

/** What is said of a page that stands on `awaited`. */
export function noticeOf({ at, failure }: Awaited, now: number) {
  const read = `Some of this page was read ${agoFrom(at, now)}.`
  return failure === undefined
    ? {
        failed: false,
        title: "Waiting for the server",
        description: `${read} It changes when the server answers.`,
      }
    : {
        failed: true,
        title: "Not updating",
        description: `${failureReason(failure)} ${read} It is asked for again until the server answers.`,
      }
}
