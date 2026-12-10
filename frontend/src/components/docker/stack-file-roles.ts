/**
 * What a compose file reads from the disk, read out of its text: the folders
 * services are built from and their Dockerfiles, the env files, the bind
 * mounts, the files behind `configs` and `secrets`, and the files `include:`
 * and `extends:` pull in. Pure, so the Files view and its tests share it.
 *
 * Read from the file's lines into a small tree rather than by a YAML library:
 * the page needs only the shapes compose files are written in (block maps and
 * lists, `[a, b]` and `{ k: v }` on one line or several), and the reading is
 * linear in the file's length however it is built. Anchors, aliases, merge
 * keys and multi-line plain scalars are left unsaid rather than guessed.
 */

export type FileRoleKind =
  "build" | "dockerfile" | "env" | "mount" | "config" | "secret" | "include" | "extends"

export type FileRole = {
  role: FileRoleKind
  /** The path as the compose file writes it. */
  written: string
  /**
   * Where it is on this server: absolute, with `.` and `..` walked. Absent
   * when compose fills it in as it runs, from a variable or a home folder.
   */
  path?: string
  /** What compose fills it in from, when it does. */
  unresolved?: "variable" | "home"
  /** The service that reads it; none for what the whole file reads. */
  service?: string
  /** Where a mount lands in the container. */
  target?: string
  /** An env file with `required: false`: compose goes on without it. */
  optional?: boolean
}

/* ---------------------------------------------------------------- tree -- */

type Scalar = { kind: "scalar"; value: string }
type Seq = { kind: "seq"; items: Node[] }
type MapNode = { kind: "map"; entries: Map<string, Node> }
type Node = Scalar | Seq | MapNode

const scalar = (value: string): Scalar => ({ kind: "scalar", value })
const seq = (): Seq => ({ kind: "seq", items: [] })
const map = (): MapNode => ({ kind: "map", entries: new Map() })

/** How deep `[[[…` may nest before the rest of it is taken as nothing. */
const MAX_DEPTH = 32

/** The line without its comment: a `#` at the start or after a blank, outside quotes. */
function uncommented(body: string) {
  let quote = ""
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (quote) {
      if (c === "\\" && quote === '"') i++
      else if (c === quote) quote = ""
    } else if (c === '"' || c === "'") {
      // A quote opens a scalar only where one can start, not inside `it's`.
      if (i === 0 || " \t[{,:-".includes(body[i - 1])) quote = c
    } else if (c === "#" && (i === 0 || body[i - 1] === " " || body[i - 1] === "\t")) {
      return body.slice(0, i)
    }
  }
  return body
}

function unquote(raw: string) {
  const text = raw.trim()
  if (text.length >= 2 && text[0] === '"' && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\(.)/g, "$1")
  }
  if (text.length >= 2 && text[0] === "'" && text.endsWith("'")) {
    return text.slice(1, -1).replaceAll("''", "'")
  }
  return text
}

/** A value with its anchor (`&name`) and tag (`!!str`) taken off. */
function bare(value: string) {
  let out = value
  for (let i = 0; i < 2; i++) {
    const match = /^[&!]\S*\s*/.exec(out)
    if (match) out = out.slice(match[0].length)
  }
  return out
}

/** Where a `key:` ends — a colon followed by a blank or the end, outside quotes — or -1. */
function keyEnd(text: string) {
  let quote = ""
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === "\\" && quote === '"') i++
      else if (c === quote) quote = ""
    } else if ((c === '"' || c === "'") && i === 0) {
      quote = c
    } else if (
      c === ":" &&
      (i + 1 === text.length || text[i + 1] === " " || text[i + 1] === "\t")
    ) {
      return i
    } else if (i === 0 && (c === "[" || c === "{")) {
      return -1
    }
  }
  return -1
}

/** A `[…]` or `{…}` written on one line, read in one pass. */
function parseFlow(text: string): Node {
  let i = 0
  const blank = () => {
    while (i < text.length && (text[i] === " " || text[i] === "\t")) i++
  }
  const plain = (stops: string) => {
    const start = i
    let quote = ""
    while (i < text.length) {
      const c = text[i]
      if (quote) {
        if (c === "\\" && quote === '"') i++
        else if (c === quote) quote = ""
      } else if ((c === '"' || c === "'") && i === start) {
        quote = c
      } else if (stops.includes(c)) {
        // A flow map's key ends at a colon followed by a blank or a stop.
        if (c !== ":") break
        const next = text[i + 1]
        if (next === undefined || next === " " || next === "," || next === "}") break
      }
      i++
    }
    return unquote(text.slice(start, i))
  }
  const value = (depth: number): Node => {
    blank()
    const c = text[i]
    if (c !== "[" && c !== "{") return scalar(bare(plain(",]}")))
    if (depth >= MAX_DEPTH) {
      i = text.length
      return scalar("")
    }
    i++
    if (c === "[") {
      const out = seq()
      for (blank(); i < text.length && text[i] !== "]"; blank()) {
        if (text[i] === ",") {
          i++
          continue
        }
        const start = i
        out.items.push(value(depth + 1))
        if (i === start) i++
      }
      i++
      return out
    }
    const out = map()
    for (blank(); i < text.length && text[i] !== "}"; blank()) {
      if (text[i] === ",") {
        i++
        continue
      }
      const start = i
      const key = plain(":,}")
      if (text[i] === ":") {
        i++
        out.entries.set(key, value(depth + 1))
      } else if (key) {
        out.entries.set(key, scalar(""))
      }
      if (i === start) i++
    }
    i++
    return out
  }
  return value(0)
}

/** How far a flow collection is from closed after this piece of it: its open brackets. */
function bracketDepth(text: string, depth: number) {
  let quote = ""
  let open = depth
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === "\\" && quote === '"') i++
      else if (c === quote) quote = ""
    } else if (c === '"' || c === "'") quote = c
    else if (c === "[" || c === "{") open++
    else if (c === "]" || c === "}") open--
  }
  return open
}

type Frame = { indent: number; node: MapNode | Seq }
type Flow = { parts: string[]; depth: number; attach: (node: Node) => void }
type Pending = { indent: number; afterKey: boolean; attach: (node: Node) => void }

const isItem = (body: string) => body === "-" || body.startsWith("- ") || body.startsWith("-\t")

/** The compose file as a tree of maps, lists and strings: one pass over its lines. */
export function readTree(text: string): MapNode {
  const root = map()
  const stack: Frame[] = [{ indent: 0, node: root }]
  // Set from the closures below, which TypeScript's narrowing cannot see.
  let pending = null as Pending | null
  // The lines of a `|` or `>` block, which are text, not keys.
  let blockOver = -1
  // A flow collection written over several lines, gathered until it closes.
  let flow = null as Flow | null

  const setValue = (
    raw: string,
    indent: number,
    attach: (node: Node) => void,
    afterKey: boolean,
  ) => {
    const value = bare(raw.trim())
    // An alias names a node read elsewhere: left unsaid.
    if (value.startsWith("*")) {
      attach(scalar(""))
      return
    }
    if (value === "") {
      pending = { indent, afterKey, attach }
      return
    }
    if (/^[|>][-+0-9]*$/.test(value)) {
      blockOver = indent
      attach(scalar(""))
      return
    }
    if (value[0] === "[" || value[0] === "{") {
      const depth = bracketDepth(value, 0)
      if (depth > 0) flow = { parts: [value], depth, attach }
      else attach(parseFlow(value))
      return
    }
    attach(scalar(unquote(value)))
  }

  const keyValue = (target: MapNode, body: string, indent: number) => {
    const end = keyEnd(body)
    if (end <= 0) return
    const key = unquote(body.slice(0, end))
    setValue(body.slice(end + 1), indent, (node) => target.entries.set(key, node), true)
  }

  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw
    let indent = 0
    while (indent < line.length && (line[indent] === " " || line[indent] === "\t")) indent++
    if (blockOver >= 0) {
      if (indent === line.length || indent > blockOver) continue
      blockOver = -1
    }
    if (flow) {
      const part = uncommented(line).trim()
      flow.parts.push(part)
      flow.depth = bracketDepth(part, flow.depth)
      if (flow.depth <= 0) {
        flow.attach(parseFlow(flow.parts.join(" ")))
        flow = null
      }
      continue
    }
    const body = uncommented(line.slice(indent)).trimEnd()
    if (!body || body === "---" || body === "..." || body.startsWith("%")) continue

    const waiting: Pending | null = pending
    pending = null
    if (
      waiting &&
      (indent > waiting.indent || (waiting.afterKey && indent === waiting.indent && isItem(body)))
    ) {
      const node = isItem(body) ? seq() : map()
      waiting.attach(node)
      stack.push({ indent, node })
    }
    while (stack.length > 1) {
      const top = stack[stack.length - 1]
      if (
        top.indent > indent ||
        (top.indent === indent && top.node.kind === "seq" && !isItem(body))
      ) {
        stack.pop()
      } else break
    }
    const top = stack[stack.length - 1]
    if (top.indent !== indent) continue

    if (top.node.kind === "map") {
      if (!isItem(body)) keyValue(top.node, body, indent)
      continue
    }
    if (!isItem(body)) continue
    const list = top.node
    const rest = body.slice(1).trimStart()
    const restIndent = indent + (body.length - rest.length)
    if (rest && !isItem(rest) && rest[0] !== "[" && rest[0] !== "{" && keyEnd(rest) > 0) {
      const item = map()
      list.items.push(item)
      stack.push({ indent: restIndent, node: item })
      keyValue(item, rest, restIndent)
    } else {
      setValue(rest, indent, (node) => list.items.push(node), false)
    }
  }
  if (flow) flow.attach(parseFlow(flow.parts.join(" ")))
  return root
}

/* --------------------------------------------------------------- paths -- */

const text = (node: Node | undefined) => (node?.kind === "scalar" ? node.value : undefined)
const field = (node: Node | undefined, key: string) =>
  node?.kind === "map" ? node.entries.get(key) : undefined
const items = (node: Node | undefined): Node[] =>
  node?.kind === "seq" ? node.items : node ? [node] : []

/** An absolute path with `.` and `..` taken out, as the kernel walks it (links aside). */
export function walkPath(path: string) {
  const parts: string[] = []
  for (const part of path.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `/${parts.join("/")}`
}

/** Where a written path is on this server, from the folder it is read against. */
function resolve(written: string, base: string): Pick<FileRole, "path" | "unresolved"> {
  if (written.includes("$")) return { unresolved: "variable" }
  if (written.startsWith("~")) return { unresolved: "home" }
  return { path: walkPath(written.startsWith("/") ? written : `${base}/${written}`) }
}

/** A build context that is a repository or an archive on the web, not a folder here. */
const remote = (context: string) => /^[a-z][a-z0-9+.-]*:\/\/|^git@|^github\.com\//i.test(context)

/**
 * The parts of a short volume (`./site:/usr/share/nginx/html:ro`), split at
 * the colons outside a `${…}`, whose default may hold colons of its own.
 */
function volumeParts(spec: string) {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < spec.length; i++) {
    const c = spec[i]
    if (c === "$" && spec[i + 1] === "{") {
      depth++
      i++
    } else if (c === "}" && depth > 0) depth--
    else if (c === ":" && depth === 0) {
      parts.push(spec.slice(start, i))
      start = i + 1
    }
  }
  parts.push(spec.slice(start))
  return parts
}

/**
 * A short volume's source is a path when compose would read it as one:
 * `.`, `/` or `~` first, or a variable with a folder after it. A bare name
 * is a named volume; a bare `${VAR}` could be either and is left unsaid.
 */
function looksLikePath(source: string) {
  if (/^[./~]/.test(source)) return true
  return source.startsWith("$") && source.includes("/")
}

/**
 * What each service — and the file as a whole — reads from the disk, in the
 * order the file says it. `dir` is the project directory compose reads
 * relative paths against; `fileDir` is the compose file's own folder, which
 * `include:` and `extends.file` are read against.
 */
export function fileRoles(source: string, dir: string, fileDir = dir): FileRole[] {
  const out: FileRole[] = []
  const tree = readTree(source)
  const add = (role: Omit<FileRole, "path" | "unresolved">, base: string) => {
    const written = role.written.trim()
    if (!written) return
    out.push({ ...role, written, ...resolve(written, base) })
  }

  const services = field(tree, "services")
  const shared = { config: field(tree, "configs"), secret: field(tree, "secrets") }
  const used = { config: new Set<string>(), secret: new Set<string>() }
  if (services?.kind === "map") {
    for (const [service, spec] of services.entries) {
      const build = field(spec, "build")
      const context =
        text(build) ?? text(field(build, "context")) ?? (build?.kind === "map" ? "." : undefined)
      if (context !== undefined && !remote(context)) {
        add({ role: "build", written: context, service }, dir)
        const dockerfile = text(field(build, "dockerfile"))
        const contextAt = resolve(context, dir).path
        if (dockerfile && contextAt)
          add({ role: "dockerfile", written: dockerfile, service }, contextAt)
      }
      for (const item of items(field(spec, "env_file"))) {
        const path = text(item) ?? text(field(item, "path"))
        const required = text(field(item, "required"))
        if (path)
          add(
            { role: "env", written: path, service, optional: required === "false" || undefined },
            dir,
          )
      }
      for (const item of items(field(spec, "volumes"))) {
        const short = text(item)
        if (short !== undefined) {
          const [from, target] = volumeParts(short)
          if (target !== undefined && looksLikePath(from.trim())) {
            add({ role: "mount", written: from, service, target: target.trim() }, dir)
          }
          continue
        }
        const type = text(field(item, "type"))
        const from = text(field(item, "source"))
        if (from && (type === "bind" || (type === undefined && looksLikePath(from)))) {
          add({ role: "mount", written: from, service, target: text(field(item, "target")) }, dir)
        }
      }
      for (const role of ["config", "secret"] as const) {
        for (const item of items(field(spec, `${role}s`))) {
          const name = text(item) ?? text(field(item, "source"))
          const file = name ? text(field(field(shared[role], name), "file")) : undefined
          if (!name || !file) continue
          used[role].add(name)
          const target = text(field(item, "target"))
          add({ role, written: file, service, target }, dir)
        }
      }
      const extended = text(field(field(spec, "extends"), "file"))
      if (extended) add({ role: "extends", written: extended, service }, fileDir)
    }
  }
  // A config or secret no service takes is still a file the file names.
  for (const role of ["config", "secret"] as const) {
    const named = shared[role]
    if (named?.kind !== "map") continue
    for (const [name, spec] of named.entries) {
      const file = text(field(spec, "file"))
      if (file && !used[role].has(name)) add({ role, written: file }, dir)
    }
  }
  for (const item of items(field(tree, "include"))) {
    const paths = text(item) !== undefined ? [item] : items(field(item, "path"))
    for (const path of paths) {
      const written = text(path)
      if (written) add({ role: "include", written }, fileDir)
    }
    // An included file's env files are read against its own project directory.
    const project = text(field(item, "project_directory"))
    const base = project ? (resolve(project, fileDir).path ?? fileDir) : fileDir
    for (const env of items(field(item, "env_file"))) {
      const written = text(env)
      if (written) add({ role: "env", written }, base)
    }
  }
  return out
}
