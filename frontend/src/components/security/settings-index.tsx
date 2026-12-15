"use client"

import { useEffect, useRef, useState } from "react"
import { plural } from "@/lib/format"
import { cn } from "@/lib/utils"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"

export type IndexedSection = {
  /** The section's element id, which `SettingSection id` puts on it. */
  id: string
  title: string
  /** How many settings it holds, said beside its name. */
  count?: number
  /** It holds a staged edit. */
  edited?: boolean
}

/** How far under the scroller's top a section's head counts as the one being read. */
const READING_LINE = 96

/**
 * A settings view's sections, listed in the column beside the form from `lg`
 * and held at the top as the form scrolls: each name goes to its section, the
 * one being read is marked as the rail marks the current page, and a section
 * holding a staged edit says so in the edited ink.
 *
 * It is what lets a settings form start at the page's left edge, under the
 * identity line and the strip, rather than float in a narrow column centred
 * under a wider page (`view-frame.tsx`): the column beside the fields is the
 * way round them, not empty room.
 */
export function SettingsIndex({
  label,
  sections,
  noun = "setting",
}: {
  /** The list's accessible name: "Sections of sshd's settings". */
  label: string
  sections: IndexedSection[]
  /** What a count counts, said to a screen reader after the figure: "directive". */
  noun?: string
}) {
  const nav = useRef<HTMLElement>(null)
  const [current, setCurrent] = useState<string | undefined>(sections[0]?.id)
  // A pressed section stays the marked one through the scroll its press
  // starts, which can stop short of the reading line or at the form's foot,
  // until the reader scrolls on their own.
  const held = useRef<string | undefined>(undefined)
  const ids = sections.map((section) => section.id).join(" ")
  const drawn = sections.length >= 2

  // The current section is the last whose head has passed the reading line of
  // the box that scrolls the view, read on each scroll of that box and each
  // change of its size or of the form's.
  useEffect(() => {
    const node = nav.current
    const scroller = scrollerOf(node)
    if (!drawn || !node || !scroller) return
    const list = ids.split(" ")
    const read = () => {
      // Below `lg` the index is not drawn, and there is nothing to mark.
      if (node.getClientRects().length === 0) return
      if (held.current) {
        setCurrent(held.current)
        return
      }
      const top = scroller.getBoundingClientRect().top + READING_LINE
      let found: string | undefined
      for (const id of list) {
        const el = document.getElementById(id)
        if (!el) continue
        if (el.getBoundingClientRect().top <= top) found = id
      }
      // At the foot of the form the last section is the one being read, even
      // when it is too short to reach the line. A form that does not scroll,
      // or has not been scrolled, is at its head, not its foot.
      const foot = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
      if (scroller.scrollHeight > scroller.clientHeight + 4 && scroller.scrollTop > 0 && foot)
        found = list.at(-1)
      setCurrent(found ?? list[0])
    }
    const release = () => {
      held.current = undefined
    }
    read()
    scroller.addEventListener("scroll", read, { passive: true })
    const own = ["wheel", "touchmove", "keydown", "pointerdown"] as const
    for (const kind of own) scroller.addEventListener(kind, release, { passive: true })
    const resized = new ResizeObserver(read)
    resized.observe(scroller)
    if (scroller.firstElementChild) resized.observe(scroller.firstElementChild)
    return () => {
      scroller.removeEventListener("scroll", read)
      for (const kind of own) scroller.removeEventListener(kind, release)
      resized.disconnect()
    }
  }, [ids, drawn])

  if (!drawn) return null
  return (
    <nav
      ref={nav}
      aria-label={label}
      data-slot="settings-index"
      // Stuck at the view's own top room, so it does not ride up with the form
      // before it stops.
      className="sticky top-6 hidden min-w-0 self-start md:top-8 lg:block"
    >
      <ul className="flex flex-col gap-0.5">
        {sections.map((section) => {
          const on = section.id === current
          // Said whole, as the eye reads it: a bare "3" is three of nothing,
          // and a mark's own words run into the name before them.
          const said = section.edited
            ? `${section.title}, edited`
            : section.count !== undefined
              ? `${section.title} ${plural(section.count, noun)}`
              : section.title
          return (
            <li key={section.id}>
              <button
                type="button"
                aria-label={said}
                aria-current={on ? "location" : undefined}
                onClick={() => {
                  held.current = section.id
                  setCurrent(section.id)
                  const target = document.getElementById(section.id)
                  // The keyboard goes with the eye, to the section's heading:
                  // a screen reader names that, where the section itself has
                  // no name to say.
                  const heading = target?.querySelector<HTMLElement>("h2, h3")
                  if (heading) {
                    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1")
                    heading.focus({ preventScroll: true })
                  }
                  scrollIntoViewRespectingMotion(target)
                }}
                className={cn(
                  "flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-left text-body focus-ring transition-colors",
                  on
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-row-hover hover:text-foreground",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{section.title}</span>
                {section.edited ? (
                  <span className="shrink-0 text-hint" style={{ color: "var(--git-modified)" }}>
                    edited
                  </span>
                ) : section.count !== undefined ? (
                  <span className="numeric shrink-0 text-hint text-faint">{section.count}</span>
                ) : null}
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

/** The nearest box above `node` that scrolls its contents. */
function scrollerOf(node: HTMLElement | null): HTMLElement | null {
  for (let el = node?.parentElement; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY
    if (overflow === "auto" || overflow === "scroll") return el
  }
  return null
}
