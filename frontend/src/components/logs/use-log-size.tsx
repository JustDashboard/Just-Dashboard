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
      <span
        aria-hidden
        ref={ruler}
        className="pointer-events-none invisible absolute h-[1rem] w-px"
      />
    ),
  }
}

// Match controls, Clear and Search take different shares of the field.
// Measure the input's own text area, including when only the font changes.
export function useFilterHint(hint: string, short: string) {
  const ref = useRef<HTMLInputElement>(null)
  const [placeholder, setPlaceholder] = useState(short)
  useLayoutEffect(() => {
    const field = ref.current!
    const canvas = document.createElement("canvas").getContext("2d")
    if (!canvas) return
    const measure = () => {
      const style = getComputedStyle(field)
      const font = getComputedStyle(field, "::placeholder")
      const width =
        field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      canvas.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
      const fits = (text: string) => Math.ceil(canvas.measureText(text).width) + 2 <= width
      setPlaceholder(fits(hint) ? hint : fits(short) ? short : short.split(" ")[0])
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(field)
    document.fonts.addEventListener("loadingdone", measure)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener("loadingdone", measure)
    }
  }, [hint, short])
  return [ref, placeholder] as const
}
