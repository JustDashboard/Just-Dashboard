"use client"

import { useEffect, useRef, useState } from "react"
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
}: {
  /** The list's accessible name: "Sections of sshd's settings". */
  label: string
  sections: IndexedSection[]
}) {
  const nav = useRef<HTMLElement>(null)
  const [current, setCurrent] = useState<string | undefined>(sections[0]?.id)
  const ids = sections.map((section) => section.id).join(" ")

  // The current section is the last whose head has passed the reading line of
  // the box that scrolls the view, read on each scroll of that box.
  useEffect(() => {
    const scroller = scrollerOf(nav.current)
    if (!scroller) return
    const read = () => {
      const top = scroller.getBoundingClientRect().top + READING_LINE
      let found: string | undefined
      for (const id of ids.split(" ")) {
        const el = document.getElementById(id)
        if (!el) continue
        if (el.getBoundingClientRect().top <= top) found = id
      }
      // At the foot of the form the last section is the one being read, even
      // when it is too short to reach the line.
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4)
        found = ids.split(" ").at(-1)
      setCurrent(found ?? ids.split(" ")[0])
    }
    read()
    scroller.addEventListener("scroll", read, { passive: true })
    return () => scroller.removeEventListener("scroll", read)
  }, [ids])

  if (sections.length < 2) return null
  return (
    <nav
      ref={nav}
      aria-label={label}
      data-slot="settings-index"
      className="sticky top-6 hidden min-w-0 self-start lg:block"
    >
      <ul className="flex flex-col gap-0.5">
        {sections.map((section) => {
          const on = section.id === current
          return (
            <li key={section.id}>
              <button
                type="button"
                aria-current={on ? "location" : undefined}
                onClick={() => {
                  // The keyboard goes with the eye, so the next Tab is in the section.
                  scrollIntoViewRespectingMotion(document.getElementById(section.id), {
                    focus: true,
                  })
                  setCurrent(section.id)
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
