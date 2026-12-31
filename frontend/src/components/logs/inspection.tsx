"use client"

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { usePhonePaneBack } from "@/hooks/use-phone-pane-back"
import { cn } from "@/lib/utils"
import { useBelow, useShortTouch } from "@/lib/breakpoints"
import { ChevronDown, ChevronUp, Cross } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { PaneHeader } from "@/components/panel"
import { PaneBack } from "@/components/phone-panes"
import { useLogSize } from "@/components/logs/use-log-size"
import { useLogBookmark } from "@/components/logs/use-log-bookmark"

type Room = { wide: boolean; short: boolean; chart: boolean }
export type InspectionList = Room & {
  scrollRef: RefObject<HTMLDivElement | null>
  selected: number
  select: (index: number) => void
}
export type InspectionControls = {
  single: boolean
  close: () => void
  previous?: () => void
  next?: () => void
  remember: (action: string) => void
}
type Place = { key: string; offset: number; detail: number; action: string }

// At scrollTop zero the browser will follow a prepend, even if the reader
// is inspecting the first row. Keep that row's place as the feed changes.
// Measuring against the scroller also accounts for any anchoring the browser
// already did away from the top, and leaves the reader free to scroll.
function useRowAnchor(
  scrollRef: RefObject<HTMLDivElement | null>,
  key: string | undefined,
  index: number,
) {
  const anchor = useRef<{ key: string; top: number } | null>(null)
  useLayoutEffect(() => {
    const list = scrollRef.current
    const row = list?.querySelector<HTMLElement>(`[data-inspect-row="${index}"]`)
    if (!list || !row || !key) {
      anchor.current = null
      return
    }
    const top = () => row.getBoundingClientRect().top - list.getBoundingClientRect().top
    if (anchor.current?.key === key) list.scrollTop += top() - anchor.current.top
    const remember = () => {
      anchor.current = { key, top: top() }
    }
    remember()
    list.addEventListener("scroll", remember)
    return () => list.removeEventListener("scroll", remember)
  }, [scrollRef, key, index])
}

function useInspectionRoom() {
  const { measure, width, height } = useLogSize()
  const phone = useBelow("lg")
  const landscape = useShortTouch()
  // The list keeps its row height and heading when its inspector opens.
  const wide = width >= 36
  return {
    measure,
    wide,
    short: landscape || height < 20,
    chart: wide && height >= 30,
    single: phone || width < 45,
  }
}

function useRememberSelection(
  key: string | undefined,
  list: RefObject<HTMLDivElement | null>,
  inspector: RefObject<HTMLDivElement | null>,
  save: (place: Place) => void,
) {
  return (action: string) => {
    const panel = inspector.current
    if (!key || !panel) return
    save({
      key,
      offset: list.current?.scrollTop ?? 0,
      detail: panel.querySelector<HTMLElement>("[data-inspection-body]")?.scrollTop ?? 0,
      action,
    })
  }
}

/**
 * A request or statement is read beside its list when there is room. On a
 * phone the list stays mounted at the same size and offset underneath its
 * one visible detail. The key stays in memory. A refreshed list can lose an
 * entry without silently switching the inspector to its new neighbour.
 */
export function LogInspection<T>({
  entries,
  keys,
  bookmark,
  header,
  children,
  detail,
}: {
  entries: T[]
  keys: string[]
  bookmark: string
  header?: (room: Room) => ReactNode
  children: (list: InspectionList) => ReactNode
  detail: (entry: T, controls: InspectionControls) => ReactNode
}) {
  const { measure, single, ...room } = useInspectionRoom()
  const scrollRef = useRef<HTMLDivElement>(null)
  const inspector = useRef<HTMLDivElement>(null)
  const [arrival, save] = useLogBookmark<Place>(bookmark)
  const restore = useRef(arrival)
  const [held, hold] = useState<{ key: string; entry: T; walked: boolean }>()
  const selected = held ? keys.indexOf(held.key) : -1
  useRowAnchor(scrollRef, held?.key, selected)
  const alone = single && !!held
  const active = useRef<string | null>(null)
  const pending = useRef<{ place: Place; fallback: HTMLElement; ready: boolean } | null>(null)
  const [, arrived] = useState(0)
  const open = (index: number, walked = false) =>
    hold({ key: keys[index], entry: entries[index], walked })
  const select = (index: number) => (index === selected ? hold(undefined) : open(index))
  const close = () => hold(undefined)
  const walk = (index: number) => () => open(index, true)
  const previous = selected > 0 ? walk(selected - 1) : undefined
  const next = selected >= 0 && selected < entries.length - 1 ? walk(selected + 1) : undefined
  const body = () => inspector.current?.querySelector<HTMLElement>("[data-inspection-body]")
  const first = () => inspector.current?.querySelector<HTMLButtonElement>("button:enabled")
  const remember = useRememberSelection(held?.key, scrollRef, inspector, save)

  // The list may arrive after the page, or the first read may be empty.
  useLayoutEffect(() => {
    const list = scrollRef.current
    if (!list) return
    const saved = restore.current
    if (!held && saved && entries.length) {
      const index = keys.indexOf(saved.key)
      list.scrollTop = saved.offset
      if (index !== -1) {
        open(index)
        return
      }
      restore.current = null
      list.focus({ preventScroll: true })
    }
    const row = (index: number) =>
      list.querySelector<HTMLButtonElement>(`[data-inspect-row="${index}"]`)
    const last = active.current
    active.current = held?.key ?? null
    if (!held && last !== null) {
      pending.current = null
      const target = row(keys.indexOf(last)) ?? list
      target.focus({ preventScroll: true })
      return
    }
    if (!held || !inspector.current) return
    if (last !== held.key) {
      const scroll = body()
      if (scroll) scroll.scrollTop = saved?.detail ?? 0
      const fallback = first()
      if (saved || single) fallback?.focus({ preventScroll: true })
      pending.current = saved && fallback ? { place: saved, fallback, ready: false } : null
      const back = pending.current
      // A tab opens its panel while the mouse is still down on it, and takes the focus once this is
      // done. A list the tab remembers is there by then, so what is focused here is focused again
      // when the press is over.
      if (back)
        requestAnimationFrame(() => {
          if (pending.current !== back) return
          back.ready = true
          back.fallback.focus({ preventScroll: true })
          arrived((n) => n + 1)
        })
      if (held.walked) row(selected)?.scrollIntoView({ block: "nearest" })
      restore.current = null
    } else if (
      single &&
      !inspector.current.contains(document.activeElement) &&
      list.contains(document.activeElement)
    ) {
      first()?.focus({ preventScroll: true })
    }

    // A deployment must answer which container served the request before
    // Output can appear. Never take focus back from a reader who moved on.
    const waiting = pending.current
    if (!waiting?.ready) return
    if (document.activeElement !== waiting.fallback) {
      pending.current = null
      return
    }
    const action = inspector.current.querySelector<HTMLButtonElement>(
      `[data-inspection-action="${waiting.place.action}"]`,
    )
    if (action) {
      const scroll = body()
      if (scroll) scroll.scrollTop = waiting.place.detail
      action.focus({ preventScroll: true })
      pending.current = null
    }
  })

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {measure}
      <div className={cn("contents", alone && "invisible")} inert={alone}>
        {header?.(room)}
      </div>
      <div
        className="flex min-h-0 min-w-0 flex-1"
        onKeyDown={(event) => {
          if (!held || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
            return
          const target = event.target as HTMLElement
          if (
            !event.currentTarget.contains(target) ||
            target.closest("input, textarea, select, [contenteditable], [role=menu], [role=dialog]")
          )
            return
          if (event.key === "Escape") close()
          else if (event.key === "ArrowUp" && previous) previous()
          else if (event.key === "ArrowDown" && next) next()
          else return
          event.preventDefault()
        }}
      >
        <div
          inert={alone}
          className={cn("flex min-h-0 min-w-0 flex-1 flex-col", alone && "invisible")}
        >
          {children({ ...room, scrollRef, selected, select })}
        </div>
        {held && (
          <div
            ref={inspector}
            className={cn(
              "flex min-h-0 min-w-0 flex-col bg-card",
              single
                ? "absolute inset-0 z-raised"
                : "w-[min(26rem,42%)] shrink-0 border-l border-hairline",
            )}
          >
            {detail(held.entry, { single, close, previous, next, remember })}
          </div>
        )}
      </div>
    </div>
  )
}

export function InspectionHeader({
  controls,
  back,
  closeLabel,
  previousLabel,
  nextLabel,
  children,
}: {
  controls: InspectionControls
  back: string
  closeLabel: string
  previousLabel: string
  nextLabel: string
  children: ReactNode
}) {
  const { single, close, previous, next } = controls
  const visibleBack = usePhonePaneBack(close)
  return (
    <PaneHeader className="gap-1 pr-1 @max-2xs/record:compact-toolbar">
      {single && (
        <PaneBack ref={visibleBack} label={back} onClick={close} className="lg:inline-flex" />
      )}
      <h2 className="min-w-0 flex-1 truncate text-xs font-medium">{children}</h2>
      <IconAction
        label={previousLabel}
        tooltip={`${previousLabel} · ↑`}
        onClick={previous}
        disabled={!previous}
      >
        <ChevronUp />
      </IconAction>
      <IconAction label={nextLabel} tooltip={`${nextLabel} · ↓`} onClick={next} disabled={!next}>
        <ChevronDown />
      </IconAction>
      {!single && (
        <IconAction label={closeLabel} tooltip="Close · Esc" onClick={close}>
          <Cross />
        </IconAction>
      )}
    </PaneHeader>
  )
}
