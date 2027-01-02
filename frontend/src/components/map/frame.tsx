"use client"

import { createContext, memo, useContext } from "react"
import { useStore, type Node, type NodeProps } from "@xyflow/react"
import { ChevronDown, ChevronRight, Layers, Terminal } from "@/components/icons"
import { DimActions, IconAction } from "@/components/icon-action"
import { Status } from "@/components/status-dot"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import {
  SECTION_SHAPES,
  SECTION_TINTS,
  type SectionLook,
  type SectionShape,
  type SectionTint,
} from "@/lib/server-map"
import { FRAME, SYSTEM_LABEL, SYSTEM_LOOK, lookOf, type SystemKind } from "@/lib/server-systems"
import type { MapItem } from "@/lib/types"
import { useMediaQuery } from "@/lib/breakpoints"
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
 * The frame's verbs, one word each: fold it, give it a colour or a shape, let
 * go of the size it was given, or forget everything the reader made of it.
 *
 * Its kind's own colour and shape are marked "(default)" in their lists, and
 * choosing one forgets the reader's choice rather than writing the kind's
 * down; a kind with no colour of its own offers "None" for it. A colour's item
 * carries its swatch, being what the item is.
 */
export function sectionVerbs(
  id: string,
  data: Pick<FrameData, "kind" | "look" | "carried">,
  act: SectionActions,
): VerbSpec[] {
  const look = data.look ?? {}
  const shown = lookOf(data.kind, look)
  const own = SYSTEM_LOOK[data.kind]
  const colours: VerbSpec[] = SECTION_TINTS.map((tint) => ({
    key: `colour-${tint}`,
    label: tint === own.tint ? `${TINT_NAME[tint]} (default)` : TINT_NAME[tint],
    icon: Layers,
    mark: <SectionSwatch tint={tint} />,
    checked: shown.tint === tint,
    run: () => act.look(id, { tint: tint === own.tint ? undefined : tint }),
  }))
  if (own.tint === null) {
    colours.unshift({
      key: "colour-none",
      label: "None (default)",
      icon: Layers,
      mark: <SectionSwatch tint={null} />,
      checked: shown.tint === null,
      run: () => act.look(id, { tint: undefined }),
    })
  }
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
      submenu: colours,
    },
    {
      key: "shape",
      label: "Shape",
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
      // "Fit to contents" was three words, and the zoom bar's Fit is the
      // camera's: this is the frame sized by what is in it again.
      key: "fit",
      label: "Autosize",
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

/** Each edge against the box it is drawn on: the frame's, or a folder's tab or body. */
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

/**
 * A folder's edges, by the part they are drawn against. Against the node's box
 * its top and top right stood in the open canvas beside the tab, and the
 * body's top there had none: the top is the tab's, its corner the tab's
 * corner, and the top right and the right the body's, under the tab's height.
 */
const FOLDER_EDGES = {
  tab: ["n", "nw"],
  body: ["ne", "e"],
  frame: ["s", "w", "se", "sw"],
} as const satisfies Record<string, readonly Edge[]>

/**
 * How wide a folder's tab is: most of the frame, with room for a name, and
 * never all of it, so the body's top shows beside it and the folder is not a
 * card with a band. Whole class names, for Tailwind.
 */
const TAB_WIDTH = "w-[min(calc(100%-2rem),max(62%,24rem))]"
/** The body's top beside the tab, from where the tab ends. */
const BESIDE_TAB =
  "left-[min(calc(100%-2rem),max(62%,24rem))] right-6 -top-1.5 h-3 cursor-ns-resize"

/** A handle a frame is sized by, from one of its edges or corners. */
function Grip({ edge, place = EDGE_PLACE[edge] }: { edge: Edge; place?: string }) {
  return (
    <span
      aria-hidden
      data-edge={edge}
      className={cn("map-frame-edge nodrag nopan pointer-events-auto absolute", place)}
    />
  )
}

/**
 * The three dots a window's bar opens on. In the line's ink, not the frame's
 * colour: they stand on the line its state's dot does, and coloured they read
 * as three more states.
 */
function WindowDots() {
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-1.5">
      <span className="size-2.5 rounded-full bg-line-strong" />
      <span className="size-2.5 rounded-full bg-line-strong" />
      <span className="size-2.5 rounded-full bg-line-strong" />
    </span>
  )
}

/**
 * At the starting 50% zoom a 32px control was only 16px across. Reserve
 * the press width in screen pixels while the glyphs scale with the map.
 * Stop at half the header's width and keep clear of the top resize grip.
 * Only this wrapper follows zoom, so a pan never redraws the menus.
 */
function FrameActions({ children, folded }: { children: React.ReactNode; folded: boolean }) {
  const target = useMediaQuery("(pointer: coarse)") ? 44 : 24
  const size = useStore(({ transform }) => Math.max(32, target, Math.ceil(target / transform[2])))
  // Leave 8px above the controls for the resize grip. On an open frame,
  // the inset before the first node can absorb a taller press box.
  const height = Math.min(size, folded ? FRAME.head - 4 : FRAME.head + FRAME.pad - 10)
  return (
    <DimActions
      className={cn(
        "-mr-2 max-w-1/2 [&>button]:h-(--frame-height) [&>button]:w-(--frame-hit) [&>button]:shrink",
        !folded && height > FRAME.head - 16 && "mt-2 self-start",
      )}
      style={{ "--frame-hit": `${size}px`, "--frame-height": `${height}px` } as React.CSSProperties}
    >
      {children}
    </DimActions>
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
      // Pressed on the system's logo, the browser took the press for a drag of
      // the image and cancelled the pointer, which put the system down a few
      // pixels into its carry.
      onDragStart={(event) => event.preventDefault()}
      className={cn(
        "map-frame-head nodrag pointer-events-auto flex items-center gap-3",
        // Folded, the head is all of the frame, inside its edge.
        folded ? "h-full" : "h-16",
        shape === "window" ? "px-4" : "px-6",
        !data.fixed && "map-frame-grip nopan",
        className,
      )}
    >
      {/* The hint is said where a drag carries the system from, and not over
          its buttons, whose own tips it stood over too. */}
      <div
        title={data.fixed ? undefined : "Drag to move this system"}
        className="flex min-w-0 flex-1 items-center gap-3"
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
      </div>
      {/* A column of their own, so always drawn and quiet until the pointer
          is on the frame (`DimActions`): hidden, they kept their width empty. */}
      {controls && (
        <FrameActions folded={folded}>
          {/* The verb it does, as the menu's Fold says it. */}
          <IconAction
            label={folded ? `Unfold ${data.title}` : `Fold ${data.title}`}
            onClick={(event) => {
              event.stopPropagation()
              act.look(id, { folded: !folded })
            }}
          >
            {folded ? <ChevronRight /> : <ChevronDown />}
          </IconAction>
          <VerbMenu verbs={sectionVerbs(id, data, act)} label={`More actions for ${data.title}`} />
        </FrameActions>
      )}
    </div>
  )
}

/**
 * The frame round a system, in its outline: a card with its head as a band,
 * a folder with its head as a tab, a window with its head as a bar, or a
 * dashed outline. Only what is drawn takes the pointer: beside a folder's tab
 * is open canvas, and a drag there slides it.
 *
 * The head is held in the same element in every outline, the frame's first.
 * A folder's was in a fragment and the others' in a box, so an outline chosen
 * from the head's menu drew the head anew, and the keyboard on its menu's
 * button was dropped on the page.
 */
export const SystemFrameNode = memo(function SystemFrameNode({
  id,
  data,
}: NodeProps<Node<FrameData>>) {
  const sid = id.slice("frame:".length)
  const { tint, shape, folded } = lookOf(data.kind, data.look)
  const sizable = !data.fixed && !folded
  const folder = shape === "folder"
  const rule = "map-frame-rule map-frame-box border"
  return (
    <div
      data-map-tint={tint ?? undefined}
      data-shape={shape}
      data-folded={folded ? "" : undefined}
      data-chosen={data.chosen ? "" : undefined}
      className="map-frame pointer-events-none relative h-full w-full"
    >
      <div
        className={cn(
          "pointer-events-auto",
          rule,
          folder
            ? [
                "map-frame-tab map-frame-head-ground relative z-raised rounded-xl",
                TAB_WIDTH,
                folded ? "h-full" : "rounded-b-none border-b-0",
              ]
            : [
                "map-frame-ground flex h-full w-full flex-col overflow-hidden",
                shape === "window" ? "rounded-lg" : "rounded-xl",
                shape === "outline" && "border-dashed",
              ],
        )}
      >
        <Head
          id={sid}
          data={data}
          shape={shape}
          folded={folded}
          className={cn(
            !folder && shape !== "outline" && "map-frame-head-ground",
            !folder && !folded && "border-b",
            !folder && !folded && (shape === "outline" ? "border-dashed" : "map-frame-rule"),
          )}
        />
        {folder && sizable && FOLDER_EDGES.tab.map((edge) => <Grip key={edge} edge={edge} />)}
      </div>
      {folder && !folded ? (
        <div
          className={cn(
            "map-frame-ground pointer-events-auto absolute inset-x-0 top-16 bottom-0 -mt-px rounded-xl rounded-tl-none",
            rule,
          )}
        >
          {sizable && FOLDER_EDGES.body.map((edge) => <Grip key={edge} edge={edge} />)}
          {sizable && <Grip edge="n" place={BESIDE_TAB} />}
        </div>
      ) : null}
      {sizable &&
        (folder ? FOLDER_EDGES.frame : EDGES).map((edge) => <Grip key={edge} edge={edge} />)}
      {sizable && (
        <span aria-hidden className="map-frame-corner absolute right-2 bottom-2 size-3" />
      )}
    </div>
  )
})
