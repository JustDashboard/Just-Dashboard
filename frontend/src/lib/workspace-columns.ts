/**
 * Fit movable columns to the space the workspace actually got. Only a drag
 * changes the stored size. Opening the app sidebar, focusing an embed or
 * moving the window must leave the original choice intact.
 */
type Limits = { base: number; min: number; max: number }

function column(limits: Limits, requested: number, available = Infinity) {
  const min = limits.min
  const max = Math.max(min, Math.min(limits.max, Math.floor(available)))
  const fit = (px: number) => Math.min(max, Math.max(min, px))
  return { min, max, value: fit(requested), fit }
}

export const SESSIONS = { min: 208, max: 480, base: 288 }
export const TOOLS = { min: 256, max: 640, base: 336 }
const TERMINAL_MIN = 360

export function terminalColumns(
  width: number,
  sessions: number,
  tools: number,
  wantRail: boolean,
  wantTools: boolean,
  choice?: "sessions" | "tools" | "neither",
  rem = 16,
) {
  // Cover the controls at enlarged type without rewriting a saved pixel width.
  const scale = Math.max(1, rem / 16)
  const sized = (limits: Limits) => ({
    ...limits,
    min: Math.ceil(limits.min * scale),
    max: Math.ceil(limits.max * scale),
  })
  const rail = sized(SESSIONS)
  const panel = sized(TOOLS)
  const room = width - Math.ceil(TERMINAL_MIN * scale)
  const single = room < Math.max(rail.min, panel.min)
  const pair = !single && room < rail.min + panel.min
  // Only one column fits. The two toggles borrow that space in turn.
  const selected = choice ?? (wantRail ? "sessions" : wantTools ? "tools" : "neither")
  const showRail = !single && (pair ? selected === "sessions" : wantRail)
  const showTools = !single && (pair ? selected === "tools" : wantTools)
  const right = column(panel, tools, room - (showRail ? rail.min : 0))
  const left = column(rail, sessions, room - (showTools ? right.value : 0))
  return { single, pair, showRail, showTools, left, right }
}

export const TREE = { min: 208, max: 480, base: 240 }
// Wide enough at its base for the four views with a count on two of them.
export const WORK = { min: 300, max: 640, base: 448 }
const PREVIEW_MIN = 360

export function gitColumns(width: number, tree: number, work: number) {
  const room = width - PREVIEW_MIN
  const single = room < WORK.min
  const pair = !single && room < TREE.min + WORK.min
  const middle = column(WORK, work, room - (pair ? 0 : TREE.min))
  const left = column(TREE, tree, room - (pair ? 0 : middle.value))
  return { single, pair, left, middle }
}

export const PLACES = { base: 264, min: 200, max: 440 }
export const DETAILS = { base: 320, min: 260, max: 560 }
const FOLDER_MIN = 480

export function fileColumns(
  width: number,
  places: number,
  details: number,
  showPlaces: boolean,
  showDetails: boolean,
) {
  const room = width - FOLDER_MIN
  const single = room < PLACES.min
  const rail = showPlaces ? column(PLACES, places, room).value : 0
  const wanted = column(DETAILS, details).value
  // The inspector is available in a drawer until both saved widths fit.
  // Clamp a live drag before it could close the inspector under the pointer.
  const drawer = room < rail + wanted
  const left = column(PLACES, places, room - (showDetails && !drawer ? wanted : 0))
  const right = column(DETAILS, details, room - rail)
  return { single, drawer, left, right }
}
