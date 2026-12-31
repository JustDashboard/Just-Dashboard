"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "@/components/link"
import {
  Background,
  BackgroundVariant,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useOnSelectionChange,
  useReactFlow,
  type Node,
  type Viewport,
} from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import {
  ArrowLeftRight,
  ArrowUpDown,
  Cross,
  Download,
  EyeOff,
  Layout,
  SettingsSliders,
  SidebarRightOpen,
} from "@/components/icons"
import { get } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { grouped, plural } from "@/lib/format"
import { isTypingTarget, OWNER_SELECTOR } from "@/lib/keys"
import { motionMs } from "@/lib/motion"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useViewState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { useFullscreen } from "@/hooks/use-fullscreen"
import { useColumnRoom } from "@/hooks/use-column-width"
import { watchPhoneBack } from "@/hooks/use-phone-overlay"
import { usePoll } from "@/hooks/use-poll"
import { CANVAS_MOVE, useCanvasPinch, zoomKey } from "@/components/canvas-move"
import { arrowOf, moved, panned, type Direction } from "@/components/map/canvas-keys"
import { useConfirm } from "@/components/confirm-dialog"
import { Segments } from "@/components/segments"
import { FormFact } from "@/components/form"
import { SearchInput } from "@/components/search-input"
import { PaneHeader } from "@/components/panel"
import { PaneBar } from "@/components/phone-panes"
import { Stale } from "@/components/stale"
import { EmptyState, ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuBranch,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { useCatalog } from "@/components/database/data/use-table"
import { EngineMark } from "@/components/database/kit"
import { ContainerPicker } from "@/components/database/kit/container-picker"
import { tableParams } from "@/components/database/schema/address"
import { useSurfaceFocusReturn } from "@/components/database/schema/focus"
import { selectStatement } from "@/components/database/schema/select"
import { useSettledAddress } from "@/components/database/schema/use-settled-address"
import { useDatabase } from "@/components/database/shell/database-context"
import { HeadVerbs, WorkbenchFrame, useHeadMenu } from "@/components/database/workbench/chrome"
import { CanvasHolds, Legend, NoteDialog, Saved } from "@/components/database/diagram/chrome"
import { CanvasViewControls, CanvasZoom } from "@/components/canvas-zoom"
import {
  DIAGRAM_COLORS,
  isArranged,
  migrateDocument,
  type DiagramColor,
  type DiagramDocument,
} from "@/components/database/diagram/document"
import { saveText } from "@/lib/download"
import {
  downloadPng,
  renderSvg,
  toDbml,
  toJson,
  toMermaid,
} from "@/components/database/diagram/export"
import type { DiagramDetail } from "@/components/database/diagram/geometry"
import { FIT_PADDING } from "@/components/database/diagram/viewport"
import { useDiagramCamera, ZOOM } from "@/components/database/diagram/use-camera"
import { Inspector } from "@/components/database/diagram/inspector"
import {
  applyPositions,
  buildEdges,
  connectedTables,
  edgeSides,
  layoutGraph,
  neighbourhood,
} from "@/components/database/diagram/layout"
import { useDiagramMemory, type MemoryStatus } from "@/components/database/diagram/memory"
import { RelationEdge, type RelationEdgeData } from "@/components/database/diagram/relation-edge"
import { NODE_MENU, TableNode, type TableNodeData } from "@/components/database/diagram/table-node"
import {
  readGraph,
  type DbGraphEdge,
  type DbGraphTable,
  type DbSchemaGraph,
} from "@/components/database/diagram/types"
import { useBreakpoint, useShortTouch } from "@/lib/breakpoints"

const nodeTypes = { table: TableNode }
const edgeTypes = { relation: RelationEdge }

/** The most tables the server will put in one picture. */
const MOST = 1000
/** What "show more" asks for first: enough for most schemas, still a readable picture. */
const MORE = 400

/** The grid a table snaps to, when the layout snaps: by a drag and by the arrows. */
const GRID = 16
/**
 * The canvas under a phone's inspector. React Flow writes `visibility: visible`
 * on each table it has measured, which wins over a hidden parent: the tables
 * stayed drawn through the inspector that covers them.
 */
const COVERED = "invisible [&_*]:invisible!"

/** How many tables the address asks for; 0 is the server's own default. */
function readLimit(raw: string): number {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? Math.min(n, MOST) : 0
}

/**
 * The schema, as a diagram you can work in and come back to.
 *
 * The tables are their columns, the edges land on the rows they relate, and
 * the canvas pans, zooms and drags — that much any schema tool does. What this
 * one adds is memory and reach. Every arrangement the operator makes — a
 * table dragged into place, a lookup table hidden, a note, a colour, the
 * level of detail — is saved against the connection and comes back on the
 * next visit (`memory.ts`). And a table on the canvas is a place to go from:
 * its menu opens it in Data, Schema or Query, focuses its neighbourhood, hides
 * it, colours it; the inspector beside the canvas reads its relations both
 * ways; the whole picture exports as SVG, PNG, Mermaid, DBML or JSON; and the
 * workbench goes full-screen for a schema that needs the whole monitor.
 *
 * Which schema it is a picture of is said in the toolbar and chosen there,
 * and a table is its schema and its name together everywhere: on the canvas,
 * in what is saved, in what is exported. A picture that had to leave tables
 * out says how many, and offers the rest.
 */
export function ErDiagram() {
  const { id, engine, selection, param, href, readOnly } = useDatabase()
  const { can } = useAuth()
  useSettledAddress()
  // Which picture: one schema's, or every schema's. "Every" is said in the
  // address in so many words (`every=1`), beside the schema the reader's
  // place is in — an address with no schema in it is completed from where
  // they last were, so leaving the schema out could not mean it. An address
  // with nothing to complete it from is the picture of everything too.
  const every = param("every") === "1" || selection.schema === ""
  const schema = every ? "" : selection.schema
  const limit = readLimit(param("limit"))
  const root = useRef<HTMLDivElement>(null)

  const read = usePoll(
    async (signal) =>
      readGraph(
        await get<Partial<DbSchemaGraph>>(
          `/databases/${id}/graph`,
          { schema, limit: limit || undefined },
          signal,
        ),
        schema,
      ),
    0,
    [id, schema, limit],
  )
  // The list of schemas to choose from; the catalogue is the route that has it.
  const catalog = useCatalog(id, schema)
  const memory = useDiagramMemory({ connId: id, schema, canSave: can("service.control") })
  // Full screen: the browser's own where it is offered, and an overlay where
  // it is refused; Escape leaves the overlay once the canvas has nothing
  // transient left to clear (its own handler takes the press first).
  const screen = useFullscreen(root)
  const shortTouch = useShortTouch()

  // A document written when a table was its bare name is re-keyed once the
  // picture says which table each name was.
  const graph = read.data
  const doc = memory.document
  const update = memory.update
  useEffect(() => {
    // As a function: laid over the document it replaces, the re-keyed one
    // would keep the mark that says it still needs re-keying.
    if (graph && doc?.legacy) update(() => migrateDocument(doc, graph.tables))
  }, [graph, doc, update])

  const picker = engine.can("schemas") ? (
    <ContainerPicker
      items={catalog.data?.schemas.map((entry) => ({
        name: entry.name,
        system: entry.system,
        figure: entry.tables >= 0 ? grouped(entry.tables) : undefined,
      }))}
      current={schema}
      noun={engine.nouns.container}
      nouns={engine.nouns.containers}
      hrefOf={(name) => href("diagram", { schema: name, limit: null, every: null })}
      every={{
        label: `Every ${engine.nouns.container}`,
        href: href("diagram", { every: "1", limit: null }),
      }}
      fill={false}
    />
  ) : null
  const ready = graph && doc && !doc.legacy && graph.tables.length > 0
  const canCreate =
    can("service.control") && !readOnly && engine.capabilities.ddlOperations.includes("createTable")

  return (
    <div
      ref={root}
      data-slot="diagram"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col bg-background [&:fullscreen]:p-3",
        screen.immersive && "fixed inset-0 z-immersive p-3",
      )}
    >
      {/* Framed: a canvas is a working region with its own scroll (§2), under
          the head every workbench of a database has. The head stays in full
          screen so the database menu is always available. */}
      <WorkbenchFrame section="diagram">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {ready ? (
            <ReactFlowProvider>
              <Canvas
                // Another schema, or more of this one, is another picture.
                key={`${schema}:${limit}`}
                root={root}
                graph={graph}
                doc={doc}
                status={memory.status}
                updatedAt={memory.updatedAt}
                update={memory.update}
                reset={memory.reset}
                picker={picker}
                refresh={read.refresh}
                stale={read.error}
                shortTouch={shortTouch}
                full={screen.full}
                onFullscreen={screen.toggle}
              />
            </ReactFlowProvider>
          ) : (
            <>
              <PaneHeader className="h-10">{picker}</PaneHeader>
              {read.error && !graph ? (
                <div className="p-4">
                  <ErrorState retryable error={read.error} onRetry={read.refresh} />
                </div>
              ) : !graph || !doc || doc.legacy ? (
                <>
                  {/* The head has its final shape while the picture is read:
                      on a phone the verbs are a line of their own, and one
                      that arrived with the tables pushed the canvas down. */}
                  {!shortTouch && (
                    <HeadVerbs>
                      <Button size="sm" variant="outline" disabled>
                        <Download />
                        Export
                      </Button>
                    </HeadVerbs>
                  )}
                  <CanvasSkeleton />
                </>
              ) : (
                <div className="flex min-h-0 flex-1 items-center justify-center p-6">
                  <EmptyState
                    className="border-0"
                    mark={<EngineMark engine={engine} />}
                    title={`No tables in ${schema || `this ${engine.nouns.container}`}`}
                    action={
                      <div className="flex flex-wrap justify-center gap-2">
                        {canCreate && engine.has("schema") && (
                          <Button size="sm" variant="outline" asChild>
                            <Link href={href("schema", { table: null, new: "table" })}>
                              New {engine.nouns.object}
                            </Link>
                          </Button>
                        )}
                        {schema !== "" && engine.can("schemas") && (
                          <Button size="sm" variant="outline" asChild>
                            <Link href={href("diagram", { every: "1", limit: null })}>
                              Show every {engine.nouns.container}
                            </Link>
                          </Button>
                        )}
                      </div>
                    }
                  />
                </div>
              )}
            </>
          )}
        </div>
      </WorkbenchFrame>
    </div>
  )
}

/** The coming silhouette: a few tables, each a header and its rows. */
function CanvasSkeleton() {
  const tables = [
    { left: "8%", top: "12%", rows: 5 },
    { left: "40%", top: "8%", rows: 7 },
    { left: "40%", top: "58%", rows: 3 },
    { left: "72%", top: "30%", rows: 4 },
  ]
  return (
    <div
      role="status"
      aria-label="Reading the schema"
      className="relative min-h-0 flex-1 overflow-hidden"
    >
      {tables.map((table, index) => (
        <div
          key={index}
          aria-hidden
          className="absolute w-52 space-y-2 rounded-lg border border-hairline p-2.5"
          style={{ left: table.left, top: table.top }}
        >
          <Skeleton className="h-3.5 w-24" />
          {Array.from({ length: table.rows }, (_, row) => (
            <Skeleton key={row} className="h-2.5 w-full" />
          ))}
        </div>
      ))}
    </div>
  )
}

type ExportKind = "svg" | "png" | "mermaid" | "dbml" | "json"

/** On a rotated phone a row for Export alone takes half the available canvas. */
function DiagramExport({
  shortTouch,
  exportAs,
}: {
  shortTouch: boolean
  exportAs: (kind: ExportKind) => Promise<void>
}) {
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size={shortTouch ? "icon" : "sm"} variant="outline" aria-label="Export the diagram">
          <Download />
          {!shortTouch && "Export"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent phoneTitle="Export diagram" align="end" className="w-48">
        <DropdownMenuLabel>A picture</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => void exportAs("png")}>PNG</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void exportAs("svg")}>SVG</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>As text</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => void exportAs("mermaid")}>Mermaid</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void exportAs("dbml")}>DBML</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void exportAs("json")}>
          JSON, with this layout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return shortTouch ? menu : <HeadVerbs>{menu}</HeadVerbs>
}

function TableColours({
  value,
  onChange,
}: {
  value?: DiagramColor
  onChange: (color: DiagramColor | null) => void
}) {
  return (
    <DropdownMenuRadioGroup
      value={value ?? "none"}
      onValueChange={(next) => onChange(DIAGRAM_COLORS.find((color) => color === next) ?? null)}
    >
      <DropdownMenuRadioItem value="none">
        <span aria-hidden className="size-2.5 rounded-full border" />
        None
      </DropdownMenuRadioItem>
      {DIAGRAM_COLORS.map((color) => (
        <DropdownMenuRadioItem key={color} value={color}>
          <span
            aria-hidden
            className="size-2.5 rounded-full"
            style={{ background: `var(--tag-${color})` }}
          />
          <span className="capitalize">{color}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}

type Menu = { table: DbGraphTable; x: number; y: number }

function Canvas({
  root,
  graph,
  doc,
  status,
  updatedAt,
  update,
  reset,
  picker,
  refresh,
  stale,
  shortTouch,
  full,
  onFullscreen,
}: {
  root: React.RefObject<HTMLDivElement | null>
  graph: DbSchemaGraph
  doc: DiagramDocument
  status: MemoryStatus
  updatedAt?: string
  update: (next: Partial<DiagramDocument> | ((doc: DiagramDocument) => DiagramDocument)) => void
  reset: () => Promise<void>
  picker: React.ReactNode
  refresh: () => void
  /** The read after the one drawn failed: the picture is the last reading. */
  stale?: Error
  shortTouch: boolean
  full: boolean
  onFullscreen: () => void
}) {
  const { conn, engine, select, href, goto } = useDatabase()
  const flow = useReactFlow()
  const { confirm, dialog } = useConfirm()
  useSurfaceFocusReturn((dialog.props as { request: unknown }).request !== null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const [pickedEdge, setPickedEdge] = useState<string | null>(null)
  const [hoverEdge, setHoverEdge] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [menu, setMenu] = useState<Menu | null>(null)
  const menuFor = useRef("")
  const menuOrigin = useRef<HTMLButtonElement | null>(null)
  const [noteFor, setNoteFor] = useState<DbGraphTable | null>(null)
  // The inspector is what a table or a relation says about itself, so it
  // opens when one is chosen and gives the canvas back when nothing is. A
  // reader who wants it beside the canvas all the time pins it. On a narrow
  // window it would take the lower half of a canvas that has none to spare:
  // there it opens only when asked for, and is closed on every arrival.
  const { rowRef: frame, width, scale } = useColumnRoom()
  const wide = useBreakpoint("lg") && (!width || width >= 640 * scale)
  const [pinned, setPinned] = useViewState("databases.diagram.inspector", false)
  const [askedFor, setAskedFor] = useState(false)
  const [closedOn, setClosedOn] = useState<string | null>(null)
  const [selectedCount, setSelectedCount] = useState(0)
  // Bumped by Tidy and Reset, which change nothing the layout is keyed on but
  // still mean "lay it out again".
  const [epoch, setEpoch] = useState(0)

  const byId = useMemo(() => new Map(graph.tables.map((t) => [t.id, t])), [graph.tables])
  // More than one schema in the picture: a name is said with its schema.
  const qualified = useMemo(
    () => new Set(graph.tables.map((t) => t.schema)).size > 1,
    [graph.tables],
  )
  const schemas = useMemo(
    () => [...new Set(graph.tables.map((t) => t.schema))].filter(Boolean).sort(),
    [graph.tables],
  )
  const nameOf = useCallback(
    (table: DbGraphTable) =>
      qualified && table.schema ? `${table.schema}.${table.name}` : table.name,
    [qualified],
  )
  const hidden = useMemo(() => new Set(doc.hidden), [doc.hidden])
  const notesKey = JSON.stringify(doc.notes)
  const layoutOpts = useMemo(
    () => ({
      direction: doc.direction,
      detail: doc.detail,
      spacing: doc.spacing,
      hidden,
      notes: doc.notes,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- notesKey stands for the notes' contents
    [doc.direction, doc.detail, doc.spacing, hidden, notesKey],
  )
  const laid = useMemo(() => layoutGraph(graph, layoutOpts), [graph, layoutOpts])
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(laid.nodes)

  // The saved positions are read through a ref: a drag writes them, and a
  // drag must not be the thing that lays the diagram out again.
  const positions = useRef(doc.positions)
  useEffect(() => {
    positions.current = doc.positions
  }, [doc.positions])
  const { canvas, restored, entry, arrive, panTo, fit } = useDiagramCamera(
    graph.edges,
    focus,
    doc.viewport,
  )
  useCanvasPinch(canvas, ZOOM)

  // A drag writes positions without re-laying out the graph. Changing the
  // detail, direction, visibility or choosing Tidy deliberately lays it out.
  useEffect(() => {
    const next = applyPositions(graph, laid, positions.current, layoutOpts)
    setNodes(next)
    const timer = window.setTimeout(() => arrive(next), 0)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- arrive reads the selection and saved place only at a layout change
  }, [laid, epoch, setNodes, graph, layoutOpts])

  // Edges follow the tables: the side an edge leaves by is decided by where
  // the two tables are now, so dragging one across the diagram re-routes it.
  // They are rebuilt when a table changes sides, not on every frame of a drag.
  const sides = edgeSides(graph, nodes)
  const edges = useMemo(() => buildEdges(graph, sides, doc.detail), [graph, sides, doc.detail])

  useOnSelectionChange({
    onChange: useCallback(
      ({ nodes: picked }: { nodes: Node[] }) => setSelectedCount(picked.length),
      [],
    ),
  })

  /** Everything the focused table touches, in both directions. */
  const near = useMemo(() => (focus ? neighbourhood(graph, focus) : null), [focus, graph])

  /** Tables the search names, and which of their columns answered. */
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return null
    const out = new Map<string, string[]>()
    for (const t of graph.tables) {
      if (hidden.has(t.id)) continue
      const cols = t.columns.filter((c) => c.name.toLowerCase().includes(q)).map((c) => c.name)
      if (t.id.toLowerCase().includes(q) || cols.length > 0) out.set(t.id, cols)
    }
    return out
  }, [query, graph.tables, hidden])

  const focusTable = useCallback((table: string | null) => {
    setFocus(table)
    setPickedEdge(null)
  }, [])

  /** A table's own menu button on the canvas: where the keyboard goes back to. */
  const menuButton = (table: string) =>
    (menuFor.current === table && menuOrigin.current?.isConnected ? menuOrigin.current : null) ??
    root.current?.querySelector<HTMLElement>(`[${NODE_MENU}="${CSS.escape(table)}"]`) ??
    null

  const openMenu = useCallback(
    (table: DbGraphTable, at: { x: number; y: number }, origin?: HTMLButtonElement) => {
      menuFor.current = table.id
      menuOrigin.current = origin ?? null
      setMenu({ table, ...at })
    },
    [],
  )

  /** The positions of every table on the canvas, as the document keeps them. */
  const snapshotPositions = useCallback(() => {
    const out: Record<string, { x: number; y: number }> = { ...positions.current }
    for (const n of flow.getNodes()) out[n.id] = { x: n.position.x, y: n.position.y }
    return out
  }, [flow])

  const tidy = () => {
    const next = layoutGraph(graph, layoutOpts)
    update((d) => ({
      ...d,
      positions: Object.fromEntries(next.nodes.map((n) => [n.id, n.position])),
    }))
    setEpoch((e) => e + 1)
  }

  const hide = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return
      update((d) => ({ ...d, hidden: [...new Set([...d.hidden, ...ids])] }))
      setFocus((f) => (f && ids.includes(f) ? null : f))
      const one = ids.length === 1 ? byId.get(ids[0]) : undefined
      notify.success(one ? `Hidden ${nameOf(one)}` : `Hidden ${plural(ids.length, "table")}`, {
        description: "Bring it back from the hidden list in the toolbar.",
      })
    },
    [update, byId, nameOf],
  )
  const show = (ids: string[]) =>
    update((d) => ({ ...d, hidden: d.hidden.filter((h) => !ids.includes(h)) }))

  const isolate = (table: string) => {
    const keep = neighbourhood(graph, table)
    hide(graph.tables.map((t) => t.id).filter((t) => !keep.has(t)))
    setFocus(table)
  }

  const unrelated = useMemo(() => {
    const connected = connectedTables(graph.edges)
    return graph.tables.map((t) => t.id).filter((t) => !connected.has(t) && !hidden.has(t))
  }, [graph, hidden])

  const setColor = (table: string, color: DiagramColor | null) =>
    update((d) => {
      const colors = { ...d.colors }
      if (color) colors[table] = color
      else delete colors[table]
      return { ...d, colors }
    })

  const setNote = (table: string, note: string) =>
    update((d) => {
      const notes = { ...d.notes }
      if (note.trim()) notes[table] = note.trim()
      else delete notes[table]
      return { ...d, notes }
    })

  const alignSelected = (axis: "row" | "column") => {
    const picked = flow.getNodes().filter((n) => n.selected)
    if (picked.length < 2) return
    const gap = doc.spacing === "compact" ? 32 : 56
    const sorted = [...picked].sort((a, b) =>
      axis === "row" ? a.position.x - b.position.x : a.position.y - b.position.y,
    )
    let cursor = axis === "row" ? sorted[0].position.x : sorted[0].position.y
    const line = axis === "row" ? sorted[0].position.y : sorted[0].position.x
    const moved = new Map<string, { x: number; y: number }>()
    for (const n of sorted) {
      moved.set(n.id, axis === "row" ? { x: cursor, y: line } : { x: line, y: cursor })
      cursor += (axis === "row" ? (n.width ?? 264) : (n.height ?? 80)) + gap
    }
    setNodes((ns) => ns.map((n) => (moved.has(n.id) ? { ...n, position: moved.get(n.id)! } : n)))
    update((d) => ({ ...d, positions: { ...snapshotPositions(), ...Object.fromEntries(moved) } }))
  }

  const forget = () =>
    confirm({
      title: "Forget this layout",
      confirmLabel: "Forget layout",
      subject: {
        mark: <EngineMark engine={engine} size="sm" />,
        name: <span className="font-id">{graph.schema || conn.name}</span>,
        facts: (
          <>
            <FormFact label="Placed">{Object.keys(doc.positions).length}</FormFact>
            <FormFact label="Hidden">{doc.hidden.length}</FormFact>
            <FormFact label="Notes">{Object.keys(doc.notes).length}</FormFact>
            <FormFact label="Coloured">{Object.keys(doc.colors).length}</FormFact>
          </>
        ),
      },
      description: (
        <p>
          Where every table was placed, which are hidden, and the notes and colours on them are
          thrown away, for everybody who opens this diagram. The schema itself is untouched.
        </p>
      ),
      action: async () => {
        await reset()
        setFocus(null)
        setEpoch((e) => e + 1)
      },
    })

  const openQuery = (table: DbGraphTable) =>
    goto("query", { sql: selectStatement(engine, table.schema, table.name) })

  // What the inspector would be about, and whether it is on screen.
  const subject = focus ?? pickedEdge
  const inspector = wide ? pinned || (subject !== null && closedOn !== subject) : askedFor
  useEffect(() => {
    if (!wide && inspector) return watchPhoneBack(() => setAskedFor(false))
  }, [wide, inspector])
  useSurfaceFocusReturn(!wide && inspector)
  const toggleInspector = () => {
    if (!wide) return setAskedFor(!inspector)
    setPinned(!inspector)
    // Closed over something chosen: it stays closed for that thing.
    setClosedOn(inspector ? subject : null)
  }

  // The handful of keys a diagram wants — fit, find, the inspector, hide what
  // is focused, Escape for everything transient — and only while the keyboard
  // is in the diagram: on `window` they fired from anywhere on the page.
  const onKey = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement
    // The product's one guard (`lib/keys`), as the map's keys use.
    const typing = isTypingTarget(target) || target.closest(OWNER_SELECTOR) !== null
    if (e.key === "Escape") {
      if (typing) return
      if (!wide && inspector) {
        e.preventDefault()
        setAskedFor(false)
        return
      }
      // A focused table is cleared first; with nothing to clear, the press
      // goes on to the full screen, which leaves (`useFullscreen`).
      if (focus || pickedEdge) {
        e.preventDefault()
        focusTable(null)
      }
      // React Flow lets go of a table by blurring it, which sent the keyboard
      // to the page: it stays on the canvas, where the arrows still slide.
      if (target.closest(".react-flow__node")) {
        canvas.current?.querySelector<HTMLElement>(".react-flow")?.focus({ preventScroll: true })
      }
      return
    }
    // A whiteboard's zoom keys, as on the server's map: Ctrl or ⌘ with + and
    // −, and with 0 the real size.
    const zoom = typing ? null : zoomKey(e)
    if (zoom) {
      e.preventDefault()
      if (zoom === "in") void flow.zoomIn({ duration: motionMs(150) })
      else if (zoom === "out") void flow.zoomOut({ duration: motionMs(150) })
      else void flow.zoomTo(1, { duration: motionMs(150) })
      return
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === "f") fit()
    else if (e.key === "/") {
      e.preventDefault()
      searchRef.current?.focus()
    } else if (e.key === "i") toggleInspector()
    else if (e.key === "h" && focus) hide([focus])
  }

  // One step of the tables given, onto the grid where it snaps, kept as a
  // drag keeps them. The arrows come here, and so do the inspector's Move
  // buttons, the way to place a table with a single pointer and no drag
  // (WCAG 2.5.7).
  const moveTables = (tables: Node[], direction: Direction, shift: boolean) => {
    const grid = doc.snap ? GRID : undefined
    const next = new Map(tables.map((n) => [n.id, moved(n.position, direction, shift, { grid })]))
    setNodes((ns) => ns.map((n) => (next.has(n.id) ? { ...n, position: next.get(n.id)! } : n)))
    update((d) => ({ ...d, positions: { ...snapshotPositions(), ...Object.fromEntries(next) } }))
  }

  // The arrows, while the keyboard is on the canvas (T10). Heard before React
  // Flow's own, which moves a selection 5px and keeps nothing: here the
  // chosen tables — the selection, else the focused table — move by a step,
  // onto the grid where it snaps, and are kept as a drag keeps them. With
  // none chosen, or the layout locked, the picture slides.
  const onArrow = (e: React.KeyboardEvent) => {
    const direction = arrowOf(e)
    const box = canvas.current
    const target = e.target as HTMLElement
    if (!direction || !box || isTypingTarget(target) || target.closest(OWNER_SELECTOR)) return
    if (!target.closest(".react-flow")) return
    e.preventDefault()
    e.stopPropagation()
    const all = flow.getNodes()
    const picked = all.filter((n) => n.selected)
    const chosen = picked.length > 0 ? picked : all.filter((n) => n.id === focus)
    if (!doc.locked && chosen.length > 0) {
      moveTables(chosen, direction, e.shiftKey)
      return
    }
    const view = panned(
      flow.getViewport(),
      direction,
      e.shiftKey,
      all.length > 0
        ? {
            bounds: flow.getNodesBounds(all),
            size: { width: box.clientWidth, height: box.clientHeight },
          }
        : undefined,
    )
    void flow.setViewport(view)
    // Where the operator left the viewport, as a slide by the pointer is kept.
    if (restored.current) update({ viewport: view })
  }

  // Which way the layout runs is a word in the head's menu: it was one of
  // two unnamed glyphs beside the search.
  useHeadMenu([
    {
      key: "direction",
      label: doc.direction === "LR" ? "Lay out top to bottom" : "Lay out left to right",
      icon: doc.direction === "LR" ? ArrowUpDown : ArrowLeftRight,
      run: () => update({ direction: doc.direction === "LR" ? "TB" : "LR" }),
    },
  ])

  const active = useMemo(() => (matches ? new Set(matches.keys()) : near), [matches, near])
  const shown = useMemo(
    () =>
      nodes.map((n) => ({
        ...n,
        draggable: !doc.locked,
        data: {
          table: (n.data as { table: DbGraphTable }).table,
          dimmed: active ? !active.has(n.id) : false,
          focused: focus === n.id,
          detail: doc.detail,
          color: doc.colors[n.id],
          note: doc.notes[n.id],
          matches: matches?.get(n.id),
          locked: doc.locked,
          qualified,
          onOpen: (t: DbGraphTable) => focusTable(focus === t.id ? null : t.id),
          onMenu: openMenu,
        } satisfies TableNodeData,
      })),
    [
      nodes,
      active,
      focus,
      doc.detail,
      doc.colors,
      doc.notes,
      doc.locked,
      matches,
      qualified,
      focusTable,
      openMenu,
    ],
  )

  const shownEdges = useMemo(
    () =>
      edges.map((e) => {
        const rel = (e.data as { relation: DbGraphEdge }).relation
        const involved = active ? active.has(rel.from) && active.has(rel.to) : false
        const lit = involved || pickedEdge === e.id || hoverEdge === e.id
        return {
          ...e,
          data: {
            relation: rel,
            active: involved,
            dimmed: active ? !involved : false,
            selected: pickedEdge === e.id,
            hovered: hoverEdge === e.id,
            labelled: doc.labels,
          } satisfies RelationEdgeData,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 16,
            height: 16,
            color: lit ? "var(--color-chart-1)" : "var(--color-muted-foreground)",
          },
        }
      }),
    [edges, active, pickedEdge, hoverEdge, doc.labels],
  )

  const exportAs = async (kind: ExportKind) => {
    const base = `${conn.name}${graph.schema ? `-${graph.schema}` : ""}`.replace(
      /[^A-Za-z0-9_.-]+/g,
      "-",
    )
    try {
      if (kind === "mermaid") saveText(`${base}.mmd`, toMermaid(graph, hidden), "text/plain")
      else if (kind === "dbml")
        saveText(`${base}.dbml`, toDbml(graph, hidden, doc.notes), "text/plain")
      else if (kind === "json") saveText(`${base}.json`, toJson(graph, doc), "application/json")
      else {
        const svg = renderSvg({
          graph,
          nodes: flow.getNodes(),
          edges,
          detail: doc.detail,
          colors: doc.colors,
          notes: doc.notes,
          title: `${conn.name}${graph.schema ? ` · ${graph.schema}` : ""}`,
        })
        if (kind === "svg") saveText(`${base}.svg`, svg, "image/svg+xml")
        else await downloadPng(`${base}.png`, svg)
      }
    } catch (err) {
      notify.error("Could not export the diagram", err)
    }
  }

  const focused = focus ? byId.get(focus) : undefined
  const picked = pickedEdge ? edges.find((e) => e.id === pickedEdge) : undefined
  const pickedRelation = picked ? (picked.data as { relation: DbGraphEdge }).relation : undefined
  const next = picked ?? edges.find((e) => e.source === entry || e.target === entry)
  const related = next ? (next.data as RelationEdgeData).relation : undefined
  const hits = matches ? matches.size : null
  const hiddenHere = graph.tables.filter((t) => hidden.has(t.id))
  const more = Math.min(graph.total, MOST)
  const coverage = graph.truncated && (
    <div
      role="status"
      className={cn(
        "flex shrink-0 items-center gap-x-3 gap-y-1 text-hint text-muted-foreground",
        !shortTouch && "flex-wrap border-b border-hairline px-3 py-1.5",
      )}
    >
      <span>
        {plural(graph.tables.length, "table")} of {graph.total.toLocaleString("en-US")} are drawn:
        tables first, then views, in the server&rsquo;s order.
      </span>
      {graph.tables.length < more && (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            select({ limit: String(graph.tables.length < MORE ? Math.min(MORE, more) : more) })
          }
        >
          Draw {graph.tables.length < MORE ? Math.min(MORE, more) : more}
        </Button>
      )}
      {graph.total > MOST && (
        <span>A picture holds {MOST.toLocaleString("en-US")} at most: choose a schema.</span>
      )}
    </div>
  )

  return (
    // The keys are the diagram's own: heard while focus is inside it.
    <div ref={frame} className="flex min-h-0 min-w-0 flex-1 flex-col" onKeyDown={onKey}>
      <PaneHeader
        className={cn(
          "min-h-10 flex-wrap gap-x-1.5 gap-y-1 pointer-coarse:py-0.5 pointer-coarse:[&>button]:min-h-11 pointer-coarse:[&>button]:min-w-11",
          shortTouch && "flex-nowrap overflow-x-auto overflow-y-hidden whitespace-nowrap",
        )}
      >
        {picker}
        <SearchInput
          ref={searchRef}
          dense
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matches && matches.size > 0) {
              const first = matches.keys().next().value as string
              focusTable(first)
              panTo(first)
            }
            if (e.key === "Escape") {
              setQuery("")
              ;(e.target as HTMLInputElement).blur()
            }
          }}
          placeholder="Find a table or column"
          aria-label="Find a table or column"
          containerClassName="w-52 sm:w-52 pointer-coarse:min-w-36"
          trailing={
            query ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Clear the search"
                onClick={() => setQuery("")}
              >
                <Cross />
              </Button>
            ) : undefined
          }
        />
        {hits !== null && (
          <span aria-live="polite" className="numeric text-hint text-muted-foreground">
            {hits === 0 ? "no match" : plural(hits, "match", "matches")}
          </span>
        )}

        <Segments<DiagramDetail>
          label="How much of each table is drawn"
          value={doc.detail}
          options={[
            { value: "all", label: "Columns" },
            { value: "keys", label: "Keys" },
            { value: "names", label: "Names" },
          ]}
          onChange={(detail) => update({ detail })}
          className="ml-1 pointer-coarse:shrink-0 [&_button]:px-2 [&_button]:text-hint pointer-fine:[&_button]:h-5"
        />
        <span className="flex-1" />

        <Stale error={stale} />
        <Saved status={status} updatedAt={updatedAt} arranged={isArranged(doc)} />
        <DiagramExport shortTouch={shortTouch} exportAs={exportAs} />

        {hiddenHere.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="xs" variant="ghost" className="h-7 text-muted-foreground">
                <EyeOff />
                {hiddenHere.length} hidden
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              phoneTitle="Hidden tables"
              align="end"
              className="w-64 [--menu-limit:--spacing(80)]"
            >
              <DropdownMenuItem onSelect={() => show(hiddenHere.map((t) => t.id))}>
                Show all
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {[...hiddenHere]
                .sort((a, b) => a.id.localeCompare(b.id))
                .map((table) => (
                  <DropdownMenuItem
                    key={table.id}
                    onSelect={() => show([table.id])}
                    className="font-id text-xs"
                  >
                    {nameOf(table)}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="ghost" className="h-7" aria-label="Diagram options">
              <SettingsSliders />
              <span className="max-md:sr-only">Options</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent phoneTitle="Diagram options" align="end" className="w-64">
            <DropdownMenuLabel>Canvas</DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              checked={doc.grid}
              onCheckedChange={(v) => update({ grid: v })}
            >
              Show grid
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={doc.snap}
              onCheckedChange={(v) => update({ snap: v })}
            >
              Snap to grid
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={doc.labels}
              onCheckedChange={(v) => update({ labels: v })}
            >
              Label every relation
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={doc.locked}
              onCheckedChange={(v) => update({ locked: v })}
            >
              Lock the layout
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Spacing</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={doc.spacing}
              onValueChange={(v) => update({ spacing: v as DiagramDocument["spacing"] })}
            >
              <DropdownMenuRadioItem value="comfortable">Comfortable</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="compact">Compact</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            {selectedCount > 1 && (
              <>
                <DropdownMenuItem onSelect={() => alignSelected("row")}>
                  Arrange {selectedCount} selected in a row
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => alignSelected("column")}>
                  Arrange {selectedCount} selected in a column
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {unrelated.length > 0 && (
              <DropdownMenuItem onSelect={() => hide(unrelated)}>
                Hide {plural(unrelated.length, "table")} with no relations
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={refresh}>Read the schema again</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" disabled={!isArranged(doc)} onSelect={forget}>
              Forget this layout…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {shortTouch && coverage}
      </PaneHeader>

      {!shortTouch && coverage}

      <div
        className={cn(
          "grid min-h-0 flex-1",
          // Beside the canvas where there is room for both; below that the
          // inspector is a pane of its own and the bar at the foot moves
          // between the two, where it used to take the lower half of a
          // canvas that had none to spare.
          wide && inspector ? "grid-cols-[minmax(0,1fr)_18rem]" : "grid-cols-1",
        )}
      >
        <div
          ref={canvas}
          onKeyDownCapture={onArrow}
          inert={!wide && inspector}
          className={cn(
            "relative min-h-0 min-w-0",
            !wide && "col-start-1 row-start-1",
            !wide && inspector && COVERED,
          )}
        >
          <ReactFlow
            nodes={shown}
            edges={shownEdges}
            onNodesChange={onNodesChange}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodeClick={(_, n) => focusTable(focus === n.id ? null : n.id)}
            onNodeDoubleClick={(_, n) => {
              const t = byId.get(n.id)
              if (t) goto("data", { schema: t.schema || null, table: t.name })
            }}
            onNodeContextMenu={(e, n) => {
              e.preventDefault()
              const t = byId.get(n.id)
              if (t) openMenu(t, { x: e.clientX, y: e.clientY })
            }}
            onNodeDragStop={() => update((d) => ({ ...d, positions: snapshotPositions() }))}
            onEdgeClick={(_, e) => {
              setPickedEdge((p) => (p === e.id ? null : e.id))
              setFocus(null)
            }}
            onEdgeMouseEnter={(_, e) => setHoverEdge(e.id)}
            onEdgeMouseLeave={() => setHoverEdge(null)}
            onPaneClick={() => focusTable(null)}
            // A null event is a programmatic move — the first fit, a pan to a
            // search hit — and not something the operator asked to keep.
            onMoveEnd={(event, viewport: Viewport) => {
              if (event && restored.current) update({ viewport })
            }}
            minZoom={ZOOM.min}
            maxZoom={ZOOM.max}
            {...CANVAS_MOVE}
            proOptions={{ hideAttribution: true }}
            nodesConnectable={false}
            nodesDraggable={!doc.locked}
            elementsSelectable
            // A large schema is mostly off screen: what is not seen is not drawn.
            onlyRenderVisibleElements
            snapToGrid={doc.snap}
            snapGrid={[GRID, GRID]}
            deleteKeyCode={null}
            aria-label={`Diagram of ${graph.schema || conn.name}`}
            // A stop of its own, so the arrows reach it: a click on open
            // ground puts the keyboard here, and Tab does.
            tabIndex={0}
            className="focus-ring-inset [&_.react-flow\_\_handle]:!border-0"
          >
            {doc.grid && (
              <Background
                variant={BackgroundVariant.Dots}
                gap={24}
                size={1}
                // A prop rather than a class: React Flow's own
                // `.react-flow__background-pattern.dots` fill outranks a
                // utility on the circle, which left the dots at its default
                // grey — the brightest thing on the canvas.
                color="var(--grid-dot)"
              />
            )}
          </ReactFlow>

          <CanvasHolds
            focus={focused ? nameOf(focused) : null}
            locked={doc.locked}
            onClear={() => focusTable(null)}
            onMenu={(button) => {
              if (!focused) return
              const box = button.getBoundingClientRect()
              openMenu(focused, { x: box.left, y: box.bottom }, button)
            }}
            relation={
              !wide && related && next
                ? {
                    from: nameOf(byId.get(related.from)!),
                    to: nameOf(byId.get(related.to)!),
                    description: `${related.fromTable}.${related.fromColumn} → ${related.toTable}.${related.toColumn}`,
                    open: () => {
                      setFocus(null)
                      setPickedEdge(next.id)
                      setAskedFor(true)
                    },
                  }
                : undefined
            }
            onUnlock={() => update({ locked: false })}
          />
          {/* Keep the touch controls inside the room FIT_PADDING reserves. */}
          <CanvasViewControls
            inspecting={inspector}
            onInspector={toggleInspector}
            full={full}
            onFullscreen={onFullscreen}
            className="pointer-coarse:top-1"
          />
          <CanvasZoom
            slot="diagram-zoom"
            className="pointer-coarse:bottom-1"
            onFit={fit}
            onTidy={tidy}
            tidyLabel="Tidy: lay every table out again"
          />
          <Legend schemas={qualified ? schemas : undefined} />
        </div>

        {inspector && (
          <Inspector
            graph={graph}
            doc={doc}
            hidden={hidden}
            qualified={qualified}
            focused={focused}
            relation={pickedRelation}
            beside={wide}
            onLocateRelation={() => {
              if (!picked) return
              setAskedFor(false)
              void flow.fitView({
                nodes: [{ id: picked.source }, { id: picked.target }],
                padding: FIT_PADDING,
                duration: motionMs(300),
              })
            }}
            canQuery={engine.has("query")}
            onFocus={(table) => {
              if (!byId.has(table) || hidden.has(table)) return
              focusTable(table)
              panTo(table)
              setAskedFor(false)
            }}
            onToggleHidden={(table, visible) => (visible ? show([table]) : hide([table]))}
            onShowAll={() => show(hiddenHere.map((t) => t.id))}
            onColor={setColor}
            onNote={setNoteFor}
            onOpenTable={(t) => goto("data", { schema: t.schema || null, table: t.name })}
            onOpenStructure={(t) => goto("schema", { schema: t.schema || null, table: t.name })}
            onQuery={openQuery}
            hrefOutside={(tableSchema, table) => href("schema", tableParams(tableSchema, table))}
            onClose={toggleInspector}
            // What it shows is what its Move buttons carry: the focused table,
            // the keys' longer step a press.
            onMove={
              wide && !doc.locked && focused
                ? (direction) => {
                    const table = flow.getNode(focused.id)
                    if (table) moveTables([table], direction, true)
                  }
                : undefined
            }
          />
        )}
      </div>

      {!wide && (
        <PaneBar<"diagram" | "inspector">
          until="measured"
          label="Diagram"
          active={inspector ? "inspector" : "diagram"}
          onPick={(pane) => setAskedFor(pane === "inspector")}
          stops={[
            { key: "diagram", label: "Diagram", icon: <Layout /> },
            {
              key: "inspector",
              // Named for what it would be about.
              label: focused ? "Table" : pickedRelation ? "Relation" : "Tables",
              icon: <SidebarRightOpen />,
            },
          ]}
        />
      )}

      {/* One menu for every table, opened at the point it was asked for from —
          a table's own button or a right-click — rather than a menu per node.
          When it closes, the keyboard goes back to that table's button. */}
      <DropdownMenu open={menu !== null} onOpenChange={(open) => !open && setMenu(null)}>
        <DropdownMenuTrigger asChild>
          {/* Where the menu opens, not a control: the table's own button asked for it. */}
          <span
            aria-hidden
            className="pointer-events-none fixed size-0"
            style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }}
          />
        </DropdownMenuTrigger>
        {menu && (
          <DropdownMenuContent
            phoneTitle={nameOf(menu.table)}
            aria-label={nameOf(menu.table)}
            align="start"
            className="w-60"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              menuButton(menuFor.current)?.focus()
            }}
          >
            <DropdownMenuLabel className="truncate font-id text-xs phone-screen:hidden">
              {nameOf(menu.table)}
            </DropdownMenuLabel>
            <DropdownMenuItem
              onSelect={() =>
                goto("data", { schema: menu.table.schema || null, table: menu.table.name })
              }
            >
              Open data
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                goto("schema", { schema: menu.table.schema || null, table: menu.table.name })
              }
            >
              Open in Schema
            </DropdownMenuItem>
            {engine.has("query") && (
              <DropdownMenuItem onSelect={() => openQuery(menu.table)}>
                Open a SELECT in Query
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => focusTable(focus === menu.table.id ? null : menu.table.id)}
            >
              {focus === menu.table.id ? "Clear focus" : "Focus its neighbourhood"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => isolate(menu.table.id)}>
              Show only this and its relations
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setNoteFor(menu.table)}>
              {doc.notes[menu.table.id] ? "Edit note…" : "Add a note…"}
            </DropdownMenuItem>
            <DropdownMenuBranch
              title="Colour"
              className="w-40"
              trigger={
                <>
                  {/* The table's colour as its swatch, the one mark this menu draws. */}
                  <span aria-hidden className="flex size-4 items-center justify-center">
                    <span
                      className="size-2.5 rounded-full border"
                      style={{
                        background: doc.colors[menu.table.id]
                          ? `var(--tag-${doc.colors[menu.table.id]})`
                          : undefined,
                      }}
                    />
                  </span>
                  Colour
                </>
              }
            >
              <TableColours
                value={doc.colors[menu.table.id]}
                onChange={(color) => setColor(menu.table.id, color)}
              />
            </DropdownMenuBranch>
            <DropdownMenuItem
              onSelect={() =>
                void copyText(
                  menu.table.schema ? `${menu.table.schema}.${menu.table.name}` : menu.table.name,
                  "Name copied",
                )
              }
            >
              Copy name
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => hide([menu.table.id])}>
              Hide from the diagram
            </DropdownMenuItem>
          </DropdownMenuContent>
        )}
      </DropdownMenu>

      {noteFor && (
        <NoteDialog
          name={nameOf(noteFor)}
          returnTo={() => menuButton(noteFor.id)}
          initial={doc.notes[noteFor.id] ?? ""}
          onClose={() => setNoteFor(null)}
          onSave={(text) => {
            setNote(noteFor.id, text)
            setNoteFor(null)
          }}
        />
      )}
      {dialog}
    </div>
  )
}
