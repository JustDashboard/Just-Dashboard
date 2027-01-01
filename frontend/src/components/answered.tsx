"use client"

import { createContext, Fragment, useContext } from "react"
import type { PollState } from "@/hooks/use-poll"

/** Set around what is filled from a read the server has not answered yet. */
const Waiting = createContext(false)

/** For the parts a settings form is made of (`SettingForm`, `FormSection`): whether to hold still. */
export const useWaiting = () => useContext(Waiting)

type Read = Pick<PollState<unknown>, "loading">

/**
 * Around a form that is filled from a read.
 *
 * A page opened again is drawn with what its reads said the last time, and a form takes its values
 * once, when it is mounted or first typed in. Filled from an old answer it would save what somebody
 * has changed since, as if the person had typed it. So until the server has answered, the form is
 * there to be looked at and nothing in it can be pressed or typed in, and with the answer it is
 * mounted anew: what it holds from then on is of now.
 *
 * On a first visit there is nothing to draw the form from, and the caller's skeleton stands as
 * always. A form that opens over the page takes its row from `editCurrent` instead
 * (`lib/current-row.ts`).
 *
 * The settings sections hold still by themselves and stay each other's neighbours. Anything else is
 * `boxed`: put in an element that has no box of its own.
 */
export function Answered({
  by,
  boxed = false,
  children,
}: {
  /** The read the form is filled from, or all of them. */
  by: Read | Read[]
  boxed?: boolean
  children: React.ReactNode
}) {
  // One inside another waits for the outer one too: that one mounts all of this anew when its read
  // is answered, and what had been typed here by then would be gone.
  const outer = useWaiting()
  const waiting = outer || [by].flat().some(({ loading }) => loading)
  const held = <Waiting.Provider value={waiting}>{children}</Waiting.Provider>
  const key = waiting ? "remembered" : "answered"
  if (!boxed) return <Fragment key={key}>{held}</Fragment>
  return (
    <div key={key} inert={waiting} className="contents">
      {held}
    </div>
  )
}
