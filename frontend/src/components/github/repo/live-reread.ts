/**
 * The Actions runs' re-read while a run is live, apart from React so
 * `bun test` can drive it with a clock and a page of its own.
 *
 * It replaced a `setInterval` whose effect hung on a function made anew each
 * render, so any render started the fifteen seconds again; it read on in a
 * hidden tab, against GitHub's rate limit, where every other poll stops
 * (`hooks/poll-loop.ts`); and a read slower than the interval was aborted by
 * the next one and never landed.
 */

/** The part of `document` a re-read watches. */
export type RereadPage = Pick<
  Document,
  "visibilityState" | "addEventListener" | "removeEventListener"
>

type Timers = {
  set: (run: () => void, ms: number) => unknown
  clear: (timer: unknown) => void
}

const browserTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}

/**
 * One read, `delay` after it is armed, and only while the page is seen: a
 * hidden tab waits for its return and reads then. Returns what disarms it.
 * The caller arms it again once each answer has landed, so there is one
 * timer at a time and never a read on top of one in flight.
 */
export function armReread(
  read: () => void,
  delay: number,
  page: RereadPage = document,
  timers: Timers = browserTimers,
): () => void {
  let done = false
  const fire = () => {
    if (done) return
    done = true
    page.removeEventListener("visibilitychange", onShow)
    read()
  }
  const onShow = () => {
    if (page.visibilityState === "visible") fire()
  }
  const timer = timers.set(() => {
    if (page.visibilityState === "visible") fire()
    else page.addEventListener("visibilitychange", onShow)
  }, delay)
  return () => {
    done = true
    timers.clear(timer)
    page.removeEventListener("visibilitychange", onShow)
  }
}
