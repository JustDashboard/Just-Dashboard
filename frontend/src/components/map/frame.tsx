"use client"

import { createContext, memo, useContext, type ReactNode } from "react"
import type { Node, NodeProps } from "@xyflow/react"
import { ChevronDown, ChevronRight, Layers, Terminal } from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { Status } from "@/components/status-dot"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import {
  SECTION_SHAPES,
  SECTION_TINTS,
  type SectionLook,
  type SectionShape,
  type SectionTint,
} from "@/lib/server-map"
import { SYSTEM_LABEL, SYSTEM_LOOK, lookOf, type SystemKind } from "@/lib/server-systems"
import type { MapItem } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ItemMark, TONE_DOT } from "@/components/map/marks"

/**
 * A system's frame: the ground its diagram is drawn on, and the head it is
 * carried by.
 *
 * It was one rounded rectangle for every kind, at 42% of the card's ground,
 * so where two met one was read through the other, and nothing on it was the
 * reader's to change but where it stood (29 Nov 2026). Now it is opaque, each
 * kind has its own colour and outline (`SYSTEM_LOOK`), and the reader can give
 * it another of each, a size of their own and a fold, from the head's menu;
 * all of it is kept in the arrangement (`MapDocument.sections`).
 */

export type FrameData = {
  kind: SystemKind
  title: string
  anchor: MapItem
  anchorKind: string
  census: string
  chosen: boolean
  /** On a phone, where nothing is carried: its head slides the canvas like any other ground. */
  fixed: boolean
  /** What the reader made of it; its kind's look stands for whatever they did not choose. */
  look?: SectionLook
  /** Somewhere it was carried to, which Reset forgets with the look. */
  carried: boolean
}

/** What a frame's head can change, handed down by the canvas. */
export type SectionActions = {
  /** Change one system's look; `null` forgets it, and where it was carried. */
  look: (id: string, change: Partial<SectionLook> | null) => void
}

export const SectionActionsContext = createContext<SectionActions | null>(null)

const TINT_NAME: Record<SectionTint, string> = {
  blue: "Blue",
  cyan: "Cyan",
  green: "Green",
  violet: "Violet",
  pink: "Pink",
  amber: "Amber",
  red: "Red",
  slate: "Slate",
}

const SHAPE_NAME: Record<SectionShape, string> = {
  card: "Card",
  folder: "Folder",
  window: "Window",
  outline: "Outline",
}

/** A colour as the frame would wear it, in front of its name in the menu. */
export function SectionSwatch({
  tint,
  className,
}: {
  tint: SectionTint | null
  className?: string
}) {
  return (
    <span
      aria-hidden
      data-map-tint={tint ?? undefined}
      className={cn("map-swatch inline-block size-3.5 shrink-0 rounded-full border", className)}
    />
  )
}

/**
 * The frame's verbs, one word each: fold it, give it a colour or an outline,
 * let go of the size it was given, or forget everything the reader made of
 * it. A colour's item carries its swatch, being what the item is.
 */
export function sectionVerbs(id: string, data: FrameData, act: SectionActions): VerbSpec[] {
  const look = data.look ?? {}
  const shown = lookOf(data.kind, look)
  const own = SYSTEM_LOOK[data.kind]
  return [
    {
      key: "fold",
      label: shown.folded ? "Unfold" : "Fold",
      icon: shown.folded ? ChevronRight : ChevronDown,
      run: () => act.look(id, { folded: !shown.folded }),
    },
    {
      key: "colour",
      label: "Colour",
      icon: Layers,
      mark: <SectionSwatch tint={shown.tint} />,
      submenu: [
        {
          key: "colour-own",
          label: "Default",
          icon: Layers,
          mark: <SectionSwatch tint={own.tint} />,
          checked: look.tint === undefined,
          run: () => act.look(id, { tint: undefined }),
        },
        ...SECTION_TINTS.map((tint) => ({
          key: `colour-${tint}`,
          label: TINT_NAME[tint],
          icon: Layers,
          mark: <SectionSwatch tint={tint} />,
          checked: look.tint === tint,
          run: () => act.look(id, { tint }),
        })),
      ],
    },
    {
      key: "shape",
      label: "Outline",
      icon: Layers,
      submenu: SECTION_SHAPES.map((shape) => ({
        key: `shape-${shape}`,
        label: shape === own.shape ? `${SHAPE_NAME[shape]} (default)` : SHAPE_NAME[shape],
        icon: Layers,
        checked: shown.shape === shape,
        run: () => act.look(id, { shape: shape === own.shape ? undefined : shape }),
      })),
    },
    {
      key: "fit",
      label: "Fit to contents",
      icon: Layers,
      disabled: !look.rect,
      reason: "It is already the size of what is in it",
      run: () => act.look(id, { rect: undefined }),
    },
    {
      key: "reset",
      label: "Reset",
      icon: Layers,
      disabled: Object.keys(look).length === 0 && !data.carried,
      reason: "It is drawn as the map draws it",
      run: () => act.look(id, null),
    },
  ]
}

/** Where a frame's size is taken from: its edges and corners. */
const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const
export type Edge = (typeof EDGES)[number]

const EDGE_PLACE: Record<Edge, string> = {
  n: "inset-x-6 -top-1.5 h-3 cursor-ns-resize",
  s: "inset-x-6 -bottom-1.5 h-3 cursor-ns-resize",
  e: "inset-y-6 -right-1.5 w-3 cursor-ew-resize",
  w: "inset-y-6 -left-1.5 w-3 cursor-ew-resize",
  ne: "-top-1.5 -right-1.5 size-6 cursor-nesw-resize",
  nw: "-top-1.5 -left-1.5 size-6 cursor-nwse-resize",
  se: "-right-1.5 -bottom-1.5 size-6 cursor-nwse-resize",
  sw: "-bottom-1.5 -left-1.5 size-6 cursor-nesw-resize",
}

/** The three dots a window's bar opens on. */
function WindowDots() {
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-1.5">
      <span className="map-frame-dot size-2.5 rounded-full" />
      <span className="map-frame-dot size-2.5 rounded-full" />
      <span className="map-frame-dot size-2.5 rounded-full" />
    </span>
  )
}

/** The head: the system's mark, name, kind and state, and what can be done to its frame. */
function Head({
  id,
  data,
  shape,
  folded,
  className,
}: {
  id: string
  data: FrameData
  shape: SectionShape
  folded: boolean
  className?: string
}) {
  const act = useContext(SectionActionsContext)
  const loose = data.kind === "loose"
  const controls = !data.fixed && act
  return (
    <div
      title={data.fixed ? undefined : "Drag to move this system"}
      className={cn(
        "map-frame-head nodrag pointer-events-auto flex h-16 items-center gap-3",
        shape === "window" ? "px-4" : "px-6",
        !data.fixed && "map-frame-grip nopan",
        className,
      )}
    >
      {shape === "window" && <WindowDots />}
      {loose ? (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-hairline bg-background">
          <Layers className="size-4 text-muted-foreground" />
        </span>
      ) : (
        <ItemMark item={data.anchor} kind={data.anchorKind} />
      )}
      <div className="min-w-0 flex-1">
        <span className="map-name block truncate text-title font-semibold text-foreground">
          {data.title}
        </span>
        <span
          className={cn(
            "flex min-w-0 items-center gap-1 truncate text-hint text-muted-foreground",
            shape === "window" && "font-mono",
          )}
        >
          {shape === "window" && <Terminal aria-hidden className="size-3 shrink-0" />}
          <span className="truncate">
            {SYSTEM_LABEL[data.kind]}
            {data.census && ` · ${data.census}`}
          </span>
        </span>
      </div>
      {!loose && (
        <Status
          tone={TONE_DOT[data.anchor.tone]}
          label={data.anchor.state}
          className="max-w-[40%] min-w-0 text-hint [&>span:last-child]:truncate"
        />
      )}
      {controls && (
        <span className="map-frame-controls -mr-2 flex shrink-0 items-center">
          <IconAction
            label={folded ? `Unfold ${data.title}` : `Fold ${data.title}`}
            aria-expanded={!folded}
            onClick={(event) => {
              event.stopPropagation()
              act.look(id, { folded: !folded })
            }}
          >
            {folded ? <ChevronRight /> : <ChevronDown />}
          </IconAction>
          <VerbMenu verbs={sectionVerbs(id, data, act)} label={`${data.title}'s frame`} />
        </span>
      )}
    </div>
  )
}

/**
 * The frame round a system, in its outline: a card with its head as a band,
 * a folder with its head as a tab, a window with its head as a bar, or a
 * dashed outline. Only what is drawn takes the pointer: beside a folder's tab
 * is open canvas, and a drag there slides it.
 */
export const SystemFrameNode = memo(function SystemFrameNode({
  id,
  data,
}: NodeProps<Node<FrameData>>) {
  const sid = id.slice("frame:".length)
  const { tint, shape, folded } = lookOf(data.kind, data.look)
  const sizable = !data.fixed && !folded
  const rule = "map-frame-rule border"
  let body: ReactNode
  if (shape === "folder") {
    body = (
      <>
        <div
          className={cn(
            "map-frame-head-ground relative z-raised w-[min(100%,max(62%,24rem))] rounded-t-xl border-x border-t",
            rule,
            folded && "rounded-b-xl border-b",
          )}
        >
          <Head id={sid} data={data} shape={shape} folded={folded} />
        </div>
        {!folded && (
          <div
            className={cn(
              "map-frame-ground pointer-events-auto absolute inset-x-0 top-16 bottom-0 -mt-px rounded-xl rounded-tl-none",
              rule,
            )}
          />
        )}
      </>
    )
  } else {
    const round = shape === "window" ? "rounded-lg" : "rounded-xl"
    body = (
      <div
        className={cn(
          "map-frame-ground pointer-events-auto flex h-full w-full flex-col overflow-hidden",
          round,
          rule,
          shape === "outline" && "border-dashed",
        )}
      >
        <Head
          id={sid}
          data={data}
          shape={shape}
          folded={folded}
          className={cn(
            shape !== "outline" && "map-frame-head-ground",
            !folded && "border-b",
            !folded && shape === "outline" ? "border-dashed" : !folded && "map-frame-rule",
          )}
        />
      </div>
    )
  }
  return (
    <div
      data-map-tint={tint ?? undefined}
      data-shape={shape}
      data-folded={folded ? "" : undefined}
      data-chosen={data.chosen ? "" : undefined}
      className="map-frame pointer-events-none relative h-full w-full"
    >
      {body}
      {sizable &&
        EDGES.map((edge) => (
          <span
            key={edge}
            aria-hidden
            data-edge={edge}
            className={cn(
              "map-frame-edge nodrag nopan pointer-events-auto absolute",
              EDGE_PLACE[edge],
            )}
          />
        ))}
      {sizable && (
        <span aria-hidden className="map-frame-corner absolute right-2 bottom-2 size-3" />
      )}
    </div>
  )
})
