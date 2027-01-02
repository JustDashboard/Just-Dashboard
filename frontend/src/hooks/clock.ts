/**
 * One timer for everything on the page that reads the time on the same beat.
 *
 * A list of forty containers used to keep the time as state of the list, so every second the
 * whole table was drawn again for figures that say "3d 4h" and change once an hour. A reader of
 * this clock is asked what it says instead, and is drawn again only when that is something else
 * (`useClock` in `use-now.ts`).
 *
 * A tab nobody is looking at has no beat: the readers catch up in one when it is shown again.
 */
export type ClockPage = {
  readonly hidden: boolean
  addEventListener: (type: "visibilitychange", listener: () => void) => void
  removeEventListener: (type: "visibilitychange", listener: () => void) => void
}

export type Clock = { subscribe: (listener: () => void) => () => void }

export function createClock(everyMs: number, page: () => ClockPage = () => document): Clock {
  const listeners = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | undefined

  const beat = () => {
    for (const listener of [...listeners]) listener()
  }
  const run = () => {
    clearInterval(timer)
    timer = page().hidden ? undefined : setInterval(beat, everyMs)
  }
  const turned = () => {
    run()
    if (!page().hidden) beat()
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        page().addEventListener("visibilitychange", turned)
        run()
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return
        clearInterval(timer)
        timer = undefined
        page().removeEventListener("visibilitychange", turned)
      }
    },
  }
}

const clocks = new Map<number, Clock>()

/** The page's clock on this beat: the same one for everybody who asks for it. */
export function clockEvery(everyMs: number): Clock {
  let clock = clocks.get(everyMs)
  if (!clock) {
    clock = createClock(everyMs)
    clocks.set(everyMs, clock)
  }
  return clock
}
