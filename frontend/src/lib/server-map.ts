/**
 * What the map calls each kind of thing it draws, and what the reader kept of
 * their arrangement. The systems themselves — which things make up a
 * deployment, a stack or this dashboard, and where each one goes — are
 * `server-systems.ts`'s.
 */

export type KindDef = {
  key: string
  /** One of them, for the inspector's head: "Container". */
  label: string
  /** The page that lists every one of them. */
  href: string
}

export const KINDS: readonly KindDef[] = [
  { key: "dashboard", label: "This dashboard", href: "/dashboard" },
  { key: "projects", label: "Deployment", href: "/deploy" },
  { key: "stacks", label: "Compose stack", href: "/docker/stacks" },
  { key: "containers", label: "Container", href: "/docker/containers" },
  { key: "databases", label: "Database", href: "/databases" },
  { key: "volumes", label: "Volume", href: "/docker/volumes" },
  { key: "domains", label: "Domain", href: "/proxy/sites" },
  { key: "certificates", label: "Certificate", href: "/proxy/certificates" },
  { key: "streams", label: "Stream", href: "/proxy/streams" },
  { key: "repositories", label: "Repository", href: "/git" },
  { key: "backups", label: "Backup job", href: "/backups" },
  { key: "services", label: "Service", href: "/processes/services" },
  { key: "pm2", label: "PM2 app", href: "/processes/pm2" },
  { key: "tunnels", label: "Private network", href: "/network/vpn" },
  { key: "logs", label: "Logs", href: "/logs" },
  // Drawn only on the databases map, from the databases topology's sessions.
  { key: "host", label: "Processes here", href: "/processes" },
  { key: "remote", label: "Another machine", href: "/network/connections" },
]

const KIND_BY_KEY = new Map(KINDS.map((kind) => [kind.key, kind]))

export function kindOf(key: string): KindDef | undefined {
  return KIND_BY_KEY.get(key)
}

/** The dashboard's own address and store are its kind's items, named for what they are. */
export function kindLabel(kind: string, itemId: string) {
  if (itemId === "dashboard:site") return "Dashboard address"
  if (itemId === "dashboard:store") return "Dashboard store"
  return kindOf(kind)?.label ?? kind
}

// ---------------------------------------------------------------------------
// The document: what the reader arranged, kept per account on the server.
// ---------------------------------------------------------------------------

export type Point = { x: number; y: number }

/**
 * The colours a reader can give a system's frame: the tag hues, which are
 * labels the operator applies ("the red one is production") and so do not
 * move with the palette (`--tag-*` in `globals.css`).
 */
export const SECTION_TINTS = [
  "blue",
  "cyan",
  "green",
  "violet",
  "pink",
  "amber",
  "red",
  "slate",
] as const
export type SectionTint = (typeof SECTION_TINTS)[number]

/**
 * The outlines a system's frame can be drawn with: the card, a folder with
 * its name on a tab, a window with its bar, and a dashed outline.
 */
export const SECTION_SHAPES = ["card", "folder", "window", "outline"] as const
export type SectionShape = (typeof SECTION_SHAPES)[number]

/**
 * What the reader made of one system's frame. Each is left out until it is
 * chosen, and a system then keeps the look its kind is drawn with
 * (`SYSTEM_LOOK` in `server-systems.ts`).
 */
export type SectionLook = {
  /**
   * The frame's size, its corner against the system's own (`frames`). It is
   * never drawn smaller than what is in it: a box dragged past its edge still
   * takes the frame with it.
   */
  rect?: { x: number; y: number; width: number; height: number }
  tint?: SectionTint
  shape?: SectionShape
  /** Drawn as its head alone, with nothing in it on the canvas. */
  folded?: boolean
}

export type MapDocument = {
  version: 2
  /**
   * Where a box was dragged to, inside its system, by node id
   * (`system:project:1/db:3`). A box nobody moved has none: its place is
   * where its system's layout puts it, so a server that gains a container
   * lays it out without moving anything the reader arranged.
   */
  positions: Record<string, Point>
  /**
   * Where a whole system was carried to by its head, by system id
   * (`system:project:1`): its frame's corner on the canvas. A system nobody
   * carried has none and keeps the place the atlas gives it.
   */
  frames: Record<string, Point>
  /**
   * What the reader made of each system's frame, by system id: its size, its
   * colour, its outline, whether it is folded (absent from a document saved
   * before frames could be shaped).
   */
  sections: Record<string, SectionLook>
  /** The system the reader was last looking at, flown back to on the next visit. */
  focus?: string
  viewport?: { x: number; y: number; zoom: number }
}

export const DEFAULT_DOCUMENT: MapDocument = {
  version: 2,
  positions: {},
  frames: {},
  sections: {},
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n)
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

/**
 * A saved document read back defensively: it was written by an older page,
 * or by hand through the API, and a field the canvas cannot use is dropped
 * rather than taking the canvas down with it. A version-1 document placed the
 * boxes of the mind map this replaced; its positions mean nothing here. A
 * saved minimap switch outlives the minimap only until the next save.
 */
export function decodeDocument(raw: unknown): MapDocument {
  if (!isRecord(raw)) return DEFAULT_DOCUMENT
  if (raw.version !== 2) return DEFAULT_DOCUMENT
  const points = (from: unknown) => {
    const out: Record<string, Point> = {}
    if (isRecord(from)) {
      for (const [id, p] of Object.entries(from)) {
        if (isRecord(p) && finite(p.x) && finite(p.y)) out[id] = { x: p.x, y: p.y }
      }
    }
    return out
  }
  const sections: Record<string, SectionLook> = {}
  if (isRecord(raw.sections)) {
    for (const [id, look] of Object.entries(raw.sections)) {
      const read = decodeLook(look)
      if (read) sections[id] = read
    }
  }
  const v = raw.viewport
  const viewport =
    isRecord(v) && finite(v.x) && finite(v.y) && finite(v.zoom) && v.zoom > 0
      ? { x: v.x, y: v.y, zoom: v.zoom }
      : undefined
  return {
    version: 2,
    positions: points(raw.positions),
    // Saved before systems could be carried: none was.
    frames: points(raw.frames),
    sections,
    focus: typeof raw.focus === "string" ? raw.focus : undefined,
    viewport,
  }
}

/** One frame's look read back, keeping what the canvas can use; nothing usable is none. */
function decodeLook(raw: unknown): SectionLook | undefined {
  if (!isRecord(raw)) return undefined
  const out: SectionLook = {}
  const r = raw.rect
  if (
    isRecord(r) &&
    finite(r.x) &&
    finite(r.y) &&
    finite(r.width) &&
    finite(r.height) &&
    r.width > 0 &&
    r.height > 0
  ) {
    out.rect = { x: r.x, y: r.y, width: r.width, height: r.height }
  }
  if (SECTION_TINTS.includes(raw.tint as SectionTint)) out.tint = raw.tint as SectionTint
  if (SECTION_SHAPES.includes(raw.shape as SectionShape)) out.shape = raw.shape as SectionShape
  if (raw.folded === true) out.folded = true
  return Object.keys(out).length > 0 ? out : undefined
}

/** Whether anything was moved or sized, which Tidy up puts back. */
export function isArranged(doc: MapDocument) {
  return (
    Object.keys(doc.positions).length > 0 ||
    Object.keys(doc.frames).length > 0 ||
    Object.values(doc.sections).some((look) => look.rect)
  )
}

/**
 * Every frame's look with its size forgotten: what Tidy up keeps. A colour,
 * an outline and a fold are what the reader made of a system, not where it
 * stands, so laying the map out again leaves them.
 */
export function withoutSizes(sections: Record<string, SectionLook>) {
  const out: Record<string, SectionLook> = {}
  for (const [id, look] of Object.entries(sections)) {
    const kept = { ...look }
    delete kept.rect
    if (Object.keys(kept).length > 0) out[id] = kept
  }
  return out
}

/** One system's look changed, with a look that is left with nothing in it dropped. */
export function withLook(
  sections: Record<string, SectionLook>,
  id: string,
  change: Partial<SectionLook> | null,
): Record<string, SectionLook> {
  const { [id]: was, ...rest } = sections
  if (change === null) return rest
  const next: SectionLook = { ...was, ...change }
  for (const key of Object.keys(next) as (keyof SectionLook)[]) {
    if (next[key] === undefined || next[key] === false) delete next[key]
  }
  return Object.keys(next).length > 0 ? { ...rest, [id]: next } : rest
}

/**
 * Every canvas's arrangement is one document per account (`/map/layout`): the
 * server map's at its top, as it always was, and each other board's under
 * `boards` by name — the databases map's under `boards.databases` — so that
 * arranging one never moves anything on another, and no table or route was
 * added for a second picture of the same server.
 */
export function boardLayout(raw: unknown, board?: string): unknown {
  if (!board) return raw
  return isRecord(raw) && isRecord(raw.boards) ? raw.boards[board] : undefined
}

/** The whole document with one board's arrangement put in it, and every other kept. */
export function composeLayout(
  raw: unknown,
  board: string | undefined,
  doc: MapDocument,
): Record<string, unknown> {
  const base = isRecord(raw) ? raw : {}
  const boards = isRecord(base.boards) ? base.boards : undefined
  if (!board) return boards ? { ...doc, boards } : { ...doc }
  return { ...base, boards: { ...boards, [board]: doc } }
}
