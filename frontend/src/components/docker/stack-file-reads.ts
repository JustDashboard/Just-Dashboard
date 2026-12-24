import type { GitStatus } from "@/lib/types"
import type { FileRole, FileRoleKind } from "@/components/docker/stack-file-roles"
import { walkPath } from "@/components/docker/stack-file-roles"

/**
 * The Files view's side column: every path compose reads, once each, with
 * everything that reads it — the pure half, tested apart from the page.
 */

export type ReadPlace =
  /** The stack's directory itself. */
  | "directory"
  /** The compose file, which opens in the Compose view. */
  | "compose"
  /** The `.env` beside it, which compose fills the file's `${…}` from. */
  | "variables"
  /** `compose.override.yaml`, which compose merges over a file it found by its own name. */
  | "override"
  /** Under the stack's directory. */
  | "inside"
  /** Somewhere else on this server. */
  | "outside"
  /** Filled in as compose runs (`${DATA_DIR}`, `~`): no path to open. */
  | "unresolved"

export type ReadRow = {
  /** The absolute path, or the written one for a path compose fills in. */
  key: string
  path?: string
  /** What the row is called: the path from the directory, or the whole path out of it. */
  name: string
  place: ReadPlace
  uses: FileRole[]
  /** Whether it is a folder, as far as the file says before the disk does. */
  folder: boolean
}

const ORDER: ReadPlace[] = [
  "directory",
  "compose",
  "override",
  "variables",
  "inside",
  "outside",
  "unresolved",
]

/** The names compose finds a stack by in its directory, first found first. */
const DEFAULT_NAMES = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"]

/**
 * The override compose merges over a file it found by its own name — the
 * way the dashboard runs a stack — as the two names it may have. None for a
 * file named any other way, which compose reads alone.
 */
function overridesOf(root: string, compose: string | undefined) {
  const name = compose?.slice(compose.lastIndexOf("/") + 1)
  if (!compose || !name || !DEFAULT_NAMES.includes(name)) return []
  const dir = compose.slice(0, compose.lastIndexOf("/"))
  if ((dir || "/") !== root) return []
  const prefix = name.startsWith("docker-compose") ? "docker-compose" : "compose"
  return [".yml", ".yaml"].map((suffix) => `${dir}/${prefix}.override${suffix}`)
}

/** A row the directory may or may not hold, listed only when it is there or the file names it. */
export const listedWhenThere = (row: ReadRow) =>
  (row.place === "variables" || row.place === "override") && row.uses.length === 0

const within = (path: string, dir: string) =>
  dir === "/" || path === dir || path.startsWith(`${dir}/`)

/**
 * One row per path, in the order a reader looks: the directory, the compose
 * file, its `.env`, then what compose reads under the directory, then
 * elsewhere, then what it fills in as it runs — each in the order the file
 * first names it.
 */
export function readRows(roles: FileRole[], dir: string, composePath?: string): ReadRow[] {
  const root = walkPath(dir)
  const compose = composePath ? walkPath(composePath) : undefined
  const variables = `${root === "/" ? "" : root}/.env`
  const rows = new Map<string, ReadRow>()
  const row = (key: string, path: string | undefined, place: ReadPlace, folder = false) => {
    let found = rows.get(key)
    if (!found) {
      const name =
        path === undefined
          ? key
          : place === "directory"
            ? root.split("/").pop() || "/"
            : within(path, root) && place !== "outside"
              ? path.slice(root === "/" ? 1 : root.length + 1)
              : path
      found = { key, path, name, place, uses: [], folder }
      rows.set(key, found)
    }
    return found
  }
  row(root, root, "directory", true)
  if (compose) row(compose, compose, "compose")
  for (const path of overridesOf(root, compose)) row(path, path, "override")
  row(variables, variables, "variables")
  for (const use of roles) {
    if (use.path === undefined) {
      row(use.written, undefined, "unresolved", isFolderRole(use.role)).uses.push(use)
      continue
    }
    const place = within(use.path, root) ? "inside" : "outside"
    const found = row(use.path, use.path, place, isFolderRole(use.role))
    if (isFolderRole(use.role)) found.folder = true
    found.uses.push(use)
  }
  return [...rows.values()].sort((a, b) => ORDER.indexOf(a.place) - ORDER.indexOf(b.place))
}

/** A build context is a folder; a mount may be either, and the disk says which. */
const isFolderRole = (role: FileRoleKind) => role === "build"

/** What a path that is not there costs, by what reads it; nothing when nothing needs it. */
export function missingWords(row: ReadRow): { words: string; tone: "danger" | "warning" } | null {
  const needed = row.uses.filter((use) => !use.optional)
  const has = (...kinds: FileRoleKind[]) => needed.some((use) => kinds.includes(use.role))
  if (has("include", "extends"))
    return { words: "Compose cannot read the stack without it", tone: "danger" }
  if (has("build", "dockerfile")) return { words: "Compose cannot build from it", tone: "danger" }
  if (has("env", "config", "secret"))
    return { words: "Compose refuses to start what reads it", tone: "danger" }
  if (has("mount")) return { words: "Docker creates it empty, owned by root", tone: "warning" }
  return null
}

/** One reason and one matching word for a path the manager cannot open. */
export function closedRead(
  row: ReadRow,
  state: "there" | "missing" | "outside" | "unknown" | undefined,
): { words: string; label?: string; tone?: "danger" | "warning" } | undefined {
  // The compose file has its own view even if Files cannot open it.
  if (row.place === "compose") return
  if (row.place === "unresolved") {
    return {
      words:
        row.uses[0]?.unresolved === "home"
          ? "Compose reads ~ as the home folder of whoever runs it"
          : "Compose fills this in from a variable as it runs",
    }
  }
  if (state === "outside")
    return { label: "Restricted", words: "Outside the folders this dashboard may open" }
  if (state === "unknown")
    return { label: "Unknown", words: "The server could not check this path. It will try again." }
  if (state === "missing") {
    const consequence = missingWords(row)
    if (consequence) return { label: "Missing", ...consequence }
    if (row.uses.length && row.uses.every((use) => use.optional))
      return { label: "Optional", words: "This file is missing. Compose can run without it." }
    return { label: "Missing", words: "Not on this server's disk" }
  }
}

const VERB: Record<FileRoleKind, string> = {
  build: "built into",
  dockerfile: "builds",
  env: "read by",
  mount: "mounted into",
  config: "config of",
  secret: "secret of",
  include: "included",
  extends: "extended by",
}

/** The row's second line: how it is read and by whom, the services in the order the file names them. */
export function readsLine(row: ReadRow): { verb: string; services: string[] } {
  const services = [...new Set(row.uses.flatMap((use) => (use.service ? [use.service] : [])))]
  const first = row.uses[0]
  if (row.place === "compose") return { verb: "the stack", services: [] }
  if (row.place === "override" && !first) return { verb: "merged over it", services: [] }
  if (!first) return { verb: row.place === "variables" ? "variables" : "", services: [] }
  return { verb: VERB[first.role], services }
}

/** Where each service sees a mounted path, for the row's title. */
export function targetsOf(row: ReadRow) {
  return row.uses.flatMap((use) =>
    use.target && use.service ? [`${use.service}: ${use.target}`] : [],
  )
}

/** Each changed path, and every folder above it inside the stack, by what git calls the change. */
export function gitMarks(status: GitStatus | undefined, dir: string) {
  const out = new Map<string, string>()
  if (!status) return out
  const root = walkPath(dir)
  const repo = walkPath(status.repo.path)
  for (const file of status.files) {
    const abs = walkPath(`${repo}/${file.path}`)
    if (!abs.startsWith(`${root}/`)) continue
    out.set(abs, file.label)
    for (let up = abs.slice(0, abs.lastIndexOf("/")); up.length > root.length;) {
      if (!out.has(up)) out.set(up, "changes inside")
      up = up.slice(0, up.lastIndexOf("/"))
    }
  }
  return out
}
