"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { ReactFlowProvider } from "@xyflow/react"
import { Page, PageContext } from "@/components/page"
import { Pane } from "@/components/panel"
import { ErrorState } from "@/components/state"
import { Skeleton } from "@/components/ui/skeleton"
import { useFullscreen } from "@/hooks/use-fullscreen"
import { usePoll } from "@/hooks/use-poll"
import { get } from "@/lib/api"
import { kindOf } from "@/lib/server-map"
import { SYSTEM_KINDS, detectSystems } from "@/lib/server-systems"
import type { MapKindReading, ServerMap } from "@/lib/types"
import { cn } from "@/lib/utils"
import { MapCanvas, type Unread } from "@/components/map/canvas"
import { useMapMemory } from "@/components/map/memory"

/**
 * How often the map is read. Slower than a list page polls: the server holds
 * every source's last answer and reads each again on its own schedule, so a
 * map open all day costs about what one page of each kind would — and a
 * source still being read on arrival is asked again soon, so the map fills in
 * a few seconds after it opens rather than a poll later.
 */
const EVERY = 20_000
const FILLING = 3_000

/** The last reading, so coming back to the map draws at once while it asks again. */
let lastMap: { value: ServerMap; at: number } | null = null
if (typeof window !== "undefined") {
  window.addEventListener("jd-working-state-cleared", () => {
    lastMap = null
  })
}

/**
 * The server map's reading, kept for the next page that draws from it: the
 * server map and the databases map read the same one.
 */
export async function readServerMap(signal: AbortSignal) {
  const value = await get<ServerMap>("/map/", undefined, signal)
  if (!value || !Array.isArray(value.kinds) || !Array.isArray(value.links)) {
    throw new Error("The server answered the map with something the page cannot use.")
  }
  lastMap = { value, at: Date.now() }
  return value
}

/** The last reading while it is recent enough to draw at once, as a poll's seed. */
export function lastServerMap() {
  return lastMap && Date.now() - lastMap.at < 5 * 60_000 ? lastMap.value : undefined
}

/**
 * Whether a kind — any, or one of `kinds` — is still being read for the first
 * time, so the map is asked again soon rather than a poll later.
 */
export function stillFilling(map: ServerMap, kinds?: ReadonlySet<string>) {
  return map.kinds.some(
    (k) => (!kinds || kinds.has(k.key)) && k.state === "unread" && k.reason === "Still being read",
  )
}

/** The kinds the canvas draws whose source failed, each said over it. */
export function unreadKinds(kinds: MapKindReading[], drawn: ReadonlySet<string>): Unread[] {
  return kinds
    .filter((k) => drawn.has(k.key) && k.state === "unread")
    .map((k) => ({ key: k.key, label: `${kindOf(k.key)?.label ?? k.key}s`, reason: k.reason }))
}

/**
 * On a phone the rail's head, which names the page, is not drawn, so the
 * heading is. Held sideways, the canvas needs the height more.
 */
const PHONE_NAME =
  "max-sm:[&>h1]:not-sr-only max-sm:[&>h1]:px-[min(1.25rem,20px)] max-sm:[&>h1]:pt-3 max-sm:[&>h1]:pb-1"

/**
 * The server map: every system the server runs — each deployment, Compose
 * stack and PM2 app, this dashboard itself — drawn as its own diagram of what
 * it is made of and wired to (`lib/server-systems.ts`, `canvas.tsx`).
 *
 * A reading page held to the window as a workbench (design system §16): the
 * rail of systems, a canvas and its inspector side by side on the sheet, with
 * a hairline between each and no frame of their own (the sheet is the frame),
 * the way a database's Diagram is. Below the width those fit, one of the three at a
 * time, edge to edge, with a switcher under the page's name to pick which: the canvas alone
 * left a phone no list of systems, no inspector and no way to the command
 * the desk's inspector has, where the databases map had all three.
 */
export function ServerMapPage() {
  const asked = useSearchParams().get("system") ?? undefined
  const [seed] = useState(lastServerMap)
  const [filling, setFilling] = useState(true)
  const fetchMap = useCallback(async (signal: AbortSignal) => {
    const value = await readServerMap(signal)
    setFilling(stillFilling(value))
    return value
  }, [])
  const read = usePoll(fetchMap, filling ? FILLING : EVERY, [], { seed })
  const memory = useMapMemory()
  const map = read.data
  const systems = useMemo(() => detectSystems(map), [map])

  const root = useRef<HTMLDivElement>(null)
  const screen = useFullscreen(root)

  const ready = map && memory.document

  return (
    <Page fill="workspace" className={PHONE_NAME}>
      <PageContext title="Map" />
      <div
        ref={root}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          screen.immersive && "fixed inset-0 z-immersive bg-background",
        )}
      >
        {/* On a phone the canvas is the page, from under its name to the bar. */}
        <Pane flush className="min-h-0 flex-1 max-sm:bg-transparent">
          {ready ? (
            <ReactFlowProvider>
              <MapCanvas
                systems={systems}
                unread={unreadKinds(map.kinds, SYSTEM_KINDS)}
                doc={memory.document!}
                update={memory.update}
                saved={memory.saved}
                full={screen.full}
                onFullscreen={screen.toggle}
                initialSystem={asked}
                panes
              />
            </ReactFlowProvider>
          ) : read.error && !map ? (
            <div className="p-4">
              <ErrorState error={read.error} onRetry={read.refresh} />
            </div>
          ) : (
            <MapSkeleton />
          )}
        </Pane>
      </div>
    </Page>
  )
}

/** The coming shape: the rail of systems, and a diagram's three columns. */
export function MapSkeleton({ label = "Reading the server" }: { label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex min-h-0 flex-1 flex-col">
      <div className="grid min-h-0 flex-1 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <div className="space-y-2 border-r border-hairline p-3 max-lg:hidden">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-10 w-full rounded-lg" />
          ))}
        </div>
        <div className="relative min-h-0 overflow-hidden">
          <Skeleton className="absolute top-[38%] left-[8%] h-16 w-56 rounded-full" />
          <Skeleton className="absolute top-[34%] left-[38%] h-40 w-72 rounded-xl" />
          <Skeleton className="absolute top-[22%] right-[8%] h-24 w-56 rounded-xl" />
          <Skeleton className="absolute top-[52%] right-[8%] h-28 w-56 rounded-[50%/16px]" />
        </div>
      </div>
    </div>
  )
}
