"use client"

import { useEffect, useRef, useState } from "react"
import { plural } from "@/lib/format"
import { ChevronDown } from "@/components/icons"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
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

/** A section jump menu keeps long forms navigable without a second local list. */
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
  const nav = useRef<HTMLDivElement>(null)
  const jump = useRef<string | undefined>(undefined)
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
    const release = (event: Event) => {
      // Checking the menu again must keep the chosen section, even if a
      // final scroll or resize arrives while the menu opens at the foot.
      if (
        event.target instanceof Node &&
        node.contains(event.target) &&
        (event.type === "pointerdown" ||
          (event instanceof KeyboardEvent && ["Enter", " ", "ArrowDown"].includes(event.key)))
      ) {
        return
      }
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
  const active = sections.find((section) => section.id === current) ?? sections[0]
  return (
    <div
      ref={nav}
      data-slot="settings-index"
      className="sticky top-0 z-sticky min-w-0 bg-background py-1"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" className="max-w-full">
            <span className="text-muted-foreground">Jump to</span>
            <span className="truncate">{active.title}</span>
            <ChevronDown aria-hidden className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          phoneTitle="Jump to section"
          aria-label={label}
          align="start"
          className="w-60"
          onCloseAutoFocus={(event) => {
            // Resolve the jump after the menu closes so its trigger cannot
            // steal focus back from the section's heading.
            const id = jump.current
            jump.current = undefined
            if (!id) return
            const target = document.getElementById(id)
            if (!target) return
            event.preventDefault()
            const heading = target.querySelector<HTMLElement>("h2, h3")
            if (heading) {
              if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1")
              // The product's ring for a keyboard, not the browser's own outline.
              heading.classList.add("rounded-sm", "focus-ring")
              heading.focus({ preventScroll: true })
            }
            scrollIntoViewRespectingMotion(target)
          }}
        >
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
              <DropdownMenuItem
                key={section.id}
                aria-label={said}
                aria-current={on ? "location" : undefined}
                className="aria-[current=location]:glass-chosen"
                onSelect={() => {
                  held.current = section.id
                  jump.current = section.id
                  setCurrent(section.id)
                }}
              >
                <span className="min-w-0 flex-1 truncate">{section.title}</span>
                {section.edited ? (
                  <span className="shrink-0 text-hint" style={{ color: "var(--git-modified)" }}>
                    edited
                  </span>
                ) : section.count !== undefined ? (
                  <span className="numeric shrink-0 text-hint text-faint">{section.count}</span>
                ) : null}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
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
