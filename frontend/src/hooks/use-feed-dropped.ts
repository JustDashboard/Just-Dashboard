"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { silenceAfter, withGap } from "@/lib/feed-pace"

/**
 * Whether a socket's feed is arriving. `flowing` is whether a frame has come
 * since the feed last stopped, which is when a dot may breathe: an open alone
 * is not the feed. `dropped` is the feed declared stopped, once the socket has
 * been down for `grace` (a blip of a second does not flash *Not updating*).
 * `alive` is a frame, or wherever the caller knows the feed is back, `opened`
 * the socket's open and `closed` its close; all three keep their identity, so
 * they can sit in a socket's handlers.
 *
 * `paced` is for a feed that sends on a beat: no frame for three of its own
 * recent gaps (`silenceAfter`: never under six seconds nor over thirty) while
 * the socket is open is the feed stopped too, at once. A Docker daemon that
 * hangs blocks the listing behind the containers feed, the socket stays open
 * and its pings pass, and the dots breathed over figures from an hour before.
 *
 * The Docker overview, the Containers page and the rail beside a container
 * read the containers feed through it, so the three say alike when it stops.
 */
export function useFeedDropped({
  grace = 3_000,
  paced = false,
}: { grace?: number; paced?: boolean } = {}) {
  const [dropped, setDropped] = useState(false)
  const [flowing, setFlowing] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const quiet = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The feed's own pace: when its last frame came, and the gaps between the
  // latest few. The pace is the host's and outlives a reconnect; only the
  // gap across a close is not one of its beats. Forgotten, it left a socket
  // that reconnected during a hang thirty seconds of breathing over the
  // pair the backend handed it.
  const lastFrame = useRef(0)
  const gaps = useRef<number[]>([])
  // The socket's own close at unmount arrives after this hook's cleanup, and
  // must not arm a timer for a page that has gone.
  const gone = useRef(false)
  const listen = useCallback(() => {
    clearTimeout(quiet.current)
    quiet.current = undefined
    if (!paced || gone.current) return
    quiet.current = setTimeout(() => {
      quiet.current = undefined
      setFlowing(false)
      setDropped(true)
    }, silenceAfter(gaps.current))
  }, [paced])
  const alive = useCallback(() => {
    const now = Date.now()
    if (lastFrame.current > 0) gaps.current = withGap(gaps.current, now - lastFrame.current)
    lastFrame.current = now
    clearTimeout(timer.current)
    timer.current = undefined
    setDropped(false)
    setFlowing(true)
    listen()
  }, [listen])
  const closed = useCallback(() => {
    clearTimeout(quiet.current)
    quiet.current = undefined
    lastFrame.current = 0
    setFlowing(false)
    if (timer.current || gone.current) return
    timer.current = setTimeout(() => {
      timer.current = undefined
      setDropped(true)
    }, grace)
  }, [grace])
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      clearTimeout(timer.current)
      clearTimeout(quiet.current)
      // A cleared timer's id left here would read as one still armed after a
      // remount (a fast refresh), and no close would arm the grace again.
      timer.current = undefined
      quiet.current = undefined
    }
  }, [])
  return { dropped, flowing, alive, opened: listen, closed }
}
