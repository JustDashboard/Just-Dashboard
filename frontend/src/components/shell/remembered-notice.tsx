"use client"

import { usePathname } from "next/navigation"
import { useEffect, useLayoutEffect, useRef } from "react"
import { AskAgain } from "@/components/ask-again"
import { ReadAgo } from "@/components/stale"
import { SAY_AFTER_MS, useAwaitedReadings, type Awaited } from "@/lib/remembered"
import { failureReason, notify } from "@/lib/toast"

/**
 * Says how old a page is when it stands on what it remembers and the server is slow to answer.
 *
 * A page opened again draws its last readings while it asks for new ones. Nearly always the new
 * ones are there before anything could be said; when they are not, a figure from ten minutes ago
 * must not be read as one from now. It goes by itself when the answers land.
 *
 * A request that failed is said at once, with its reason: the page draws its failures where it has
 * nothing to draw, and here it has something.
 *
 * It is one notice for as long as the page stands so, whose words change: the keyboard that is on
 * its button stays there. One the reader has closed comes back only to say something else.
 */
export function RememberedNotice() {
  const awaited = useAwaitedReadings()
  const said = useRef<{ id?: string | number; title?: string; closed?: boolean }>({})
  useEffect(() => {
    const last = said.current
    if (!awaited) {
      if (last.id !== undefined) notify.dismiss(last.id)
      said.current = {}
      return
    }
    const { title, failed, why, then } = noticeOf(awaited)
    if (last.closed && last.title === title) return
    const say = () => {
      last.title = title
      last.closed = false
      last.id = notify.standing(failed ? "warning" : "info", title, {
        id: last.id,
        description: (
          <>
            {why} Some of this page was read <ReadAgo at={awaited.at} />. {then}
          </>
        ),
        action: <NoticeAction />,
        onDismiss: () => {
          last.closed = true
        },
      })
    }
    const timer = setTimeout(say, failed || last.title !== undefined ? 0 : SAY_AFTER_MS)
    return () => clearTimeout(timer)
  }, [awaited])
  // The shell went, and with it whatever this was about.
  useEffect(
    () => () => {
      if (said.current.id !== undefined) notify.dismiss(said.current.id)
      said.current = {}
    },
    [],
  )
  useRoomForNotice()
  return null
}

/** What is said of a page that stands on `awaited`, round its age. */
export function noticeOf({ failure }: Pick<Awaited, "failure">) {
  return failure === undefined
    ? {
        failed: false,
        title: "Waiting for the server",
        then: "It changes when the server answers.",
      }
    : {
        failed: true,
        title: "Not updating",
        why: failureReason(failure),
        then: "It is asked for again until the server answers.",
      }
}

const ROOM = "--standing-notice"
/** What a toast keeps from the window's edge at most, and so from the last row (`ui/sonner.tsx`). */
const EDGE = 24

/**
 * This notice may stand for as long as a server is down, over the foot of the page and the buttons
 * in its last rows. So the page is given room at its end to scroll them clear (`Page`). The room is
 * kept until the next page, since taking it back would move the rows of whoever has scrolled there.
 */
function useRoomForNotice() {
  const pathname = usePathname()
  useLayoutEffect(() => () => void document.documentElement.style.removeProperty(ROOM), [pathname])
}

function NoticeAction() {
  const own = useRef<HTMLDivElement>(null)
  const pathname = usePathname()
  useLayoutEffect(() => {
    const notice = own.current?.closest<HTMLElement>("[data-sonner-toast]")
    if (!notice) return
    const measure = () =>
      document.documentElement.style.setProperty(ROOM, `${notice.offsetHeight + EDGE}px`)
    measure()
    const sized = new ResizeObserver(measure)
    sized.observe(notice)
    return () => sized.disconnect()
  }, [pathname])
  return (
    <div ref={own}>
      <AskAgain size="sm" className="min-h-11 sm:pointer-fine:min-h-8" />
    </div>
  )
}
