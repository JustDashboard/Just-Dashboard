"use client"

import { useLayoutEffect, useRef, useState } from "react"

/**
 * A log can share a page with a rail or live in a sheet. Measure the frame
 * before splitting it into panes, and the size of a rem too: changing text
 * size alone need not resize the frame. The screen height stays independent
 * of the controls we move when the window is short.
 */
export function useLogSize() {
  const ruler = useRef<HTMLSpanElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0, screenHeight: 0 })
  useLayoutEffect(() => {
    const unit = ruler.current!
    const frame = unit.parentElement!
    const measure = () => {
      const rem = unit.getBoundingClientRect().height
      if (!rem || !frame.clientWidth) return
      const width = Math.floor(frame.clientWidth / rem)
      const height = Math.floor(frame.clientHeight / rem)
      const screenHeight = Math.floor(window.innerHeight / rem)
      setSize((was) =>
        was.width === width && was.height === height && was.screenHeight === screenHeight
          ? was
          : { width, height, screenHeight },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    observer.observe(unit)
    window.addEventListener("resize", measure)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [])
  return {
    ...size,
    measure: (
      <span aria-hidden ref={ruler} className="pointer-events-none invisible absolute h-4 w-px" />
    ),
  }
}
