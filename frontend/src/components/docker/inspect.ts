import {
  REDACTED_ENV_VALUE,
  isSecretEnv,
  maskCredentials,
  maskLabelValue,
  maskParts,
  maskWords,
} from "@/components/docker/container-env"

/**
 * The Engine's inspect document as the Inspect tab reads it: masked where it
 * holds a credential, split into the sections a reader looks for, and
 * narrowed to what a filter matches. Pure, so `inspect.test.js` can hold each
 * answer still.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export const MASK = "••••••••••••"

/**
 * Masks the credentials inside a decoded inspect document: what the
 * environment holds under a credential's name or in what its value carries
 * (`isSecretEnv`); on the command line and in the health check the value of a
 * flag that takes one (`--requirepass`), a `KEY=value` under a credential's
 * name, a named client's password (`redis-cli -a`) and a URL's password, the
 * program with its arguments and the entrypoint with its command each read as
 * the one argv they run as; an image's ONBUILD triggers and a start's error,
 * each read as a command line; and
 * a label, an annotation, a log option or a mount's volume driver option that
 * is one (Traefik's basic auth users, `splunk-token`, a CIFS share's `o`).
 *
 * Mirrors what the server does for anyone below system.admin
 * (`handlers_docker_manage.go`, `redactRawInspect`). For an admin the
 * server sends the real values — correctly, they are allowed to see them — but
 * the Environment tab still puts them behind a deliberate reveal, and one tab
 * over printing the same secrets unprompted made that gesture worthless. The
 * threat here is a screen, not a permission.
 *
 * Only the places the Engine puts these are walked, by their shape, not every
 * string in the document: a blanket scrub mangles labels and commands that
 * legitimately contain the word "key". A value the server already withheld
 * (`REDACTED_ENV_VALUE`) is not counted: there is nothing to reveal.
 *
 * `masked` counts every value hidden; `settings` those the Settings view
 * draws (the command, the health check, the labels, the log driver's options),
 * not a start's error, a health check's output or a mount's options.
 */
export function maskInspect(doc: Record<string, unknown>): {
  doc: Record<string, unknown>
  masked: number
  settings: number
} {
  let masked = 0
  let settings = 0
  const out: Record<string, unknown> = { ...doc }
  const words = (value: unknown, shown: boolean) => {
    if (!Array.isArray(value) || !value.every((word) => typeof word === "string")) return value
    const read = maskWords(value, MASK)
    masked += read.masked
    if (shown) settings += read.masked
    return read.masked ? read.words : value
  }
  const labels = (value: unknown, shown: boolean) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value
    const kept: Record<string, unknown> = {}
    for (const [name, text] of Object.entries(value as Record<string, unknown>)) {
      const read = typeof text === "string" ? maskLabelValue(name, text, MASK) : undefined
      kept[name] = read ? read.text : text
      masked += read?.masked ?? 0
      if (shown) settings += read?.masked ?? 0
    }
    return kept
  }
  // Fields of the copy that run as one argv, read as it (`maskParts`): a
  // string (Path) is one word. A field of any other shape is left as it is.
  const argv = (copy: Record<string, unknown>, keys: string[], shown: boolean) => {
    const parts = keys.map((key) => {
      const value = copy[key]
      if (typeof value === "string") return [value]
      if (Array.isArray(value) && value.every((word) => typeof word === "string"))
        return value as string[]
      return undefined
    })
    const read = maskParts(
      parts.map((part) => part ?? []),
      MASK,
    )
    if (!read.masked) return
    masked += read.masked
    if (shown) settings += read.masked
    keys.forEach((key, i) => {
      if (parts[i]) copy[key] = typeof copy[key] === "string" ? read.parts[i][0] : read.parts[i]
    })
  }
  // A mount's volume driver options and labels: a CIFS share's `o` holds
  // its password. Settings does not draw them.
  const mountOptions = (mount: unknown) => {
    if (!mount || typeof mount !== "object" || Array.isArray(mount)) return mount
    const m = mount as Record<string, unknown>
    const volume = m.VolumeOptions
    if (!volume || typeof volume !== "object" || Array.isArray(volume)) return mount
    const v: Record<string, unknown> = { ...(volume as Record<string, unknown>) }
    if ("Labels" in v) v.Labels = labels(v.Labels, false)
    const driver = v.DriverConfig
    if (driver && typeof driver === "object" && !Array.isArray(driver)) {
      const d = driver as Record<string, unknown>
      if ("Options" in d) v.DriverConfig = { ...d, Options: labels(d.Options, false) }
    }
    return { ...m, VolumeOptions: v }
  }
  // Text read as a command line: a start's error, a health check's output
  // (`curl -v` prints its Authorization header). Settings draws neither.
  const text = (value: unknown) => {
    if (typeof value !== "string") return value
    const read = maskCredentials(value, MASK)
    masked += read.masked
    return read.text
  }
  argv(out, ["Path", "Args"], false)
  const state = doc.State
  if (state && typeof state === "object" && !Array.isArray(state)) {
    const before = masked
    const s: Record<string, unknown> = { ...(state as Record<string, unknown>) }
    if ("Error" in s) s.Error = text(s.Error)
    const health = s.Health as Record<string, unknown> | null | undefined
    if (health && typeof health === "object" && Array.isArray(health.Log))
      s.Health = {
        ...health,
        Log: health.Log.map((run: unknown) =>
          run && typeof run === "object" && "Output" in run
            ? { ...run, Output: text((run as { Output: unknown }).Output) }
            : run,
        ),
      }
    if (masked > before) out.State = s
  }
  const host = doc.HostConfig
  if (host && typeof host === "object" && !Array.isArray(host)) {
    const h: Record<string, unknown> = { ...(host as Record<string, unknown>) }
    if ("Annotations" in h) h.Annotations = labels(h.Annotations, false)
    const logging = h.LogConfig
    if (logging && typeof logging === "object" && !Array.isArray(logging)) {
      const l = logging as Record<string, unknown>
      // Settings draws the log driver's options.
      h.LogConfig = { ...l, Config: labels(l.Config, true) }
    }
    if (Array.isArray(h.Mounts)) h.Mounts = h.Mounts.map(mountOptions)
    out.HostConfig = h
  }

  // A Config block: a container's or an image's. An image built by the
  // classic builder also carries ContainerConfig, its last build step's,
  // with the same environment and labels again; Settings draws only Config.
  const config = (value: unknown, shown: boolean) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value
    const c: Record<string, unknown> = { ...(value as Record<string, unknown>) }
    if (Array.isArray(c.Env))
      c.Env = c.Env.map((entry) => {
        if (typeof entry !== "string") return entry
        const eq = entry.indexOf("=")
        if (eq === -1) return entry
        const name = entry.slice(0, eq)
        const value = entry.slice(eq + 1)
        if (value === REDACTED_ENV_VALUE) return entry
        if (!isSecretEnv(name, value)) return entry
        masked++
        return `${name}=${MASK}`
      })
    argv(c, ["Entrypoint", "Cmd"], shown)
    const check = c.Healthcheck
    if (check && typeof check === "object" && !Array.isArray(check)) {
      const h = check as Record<string, unknown>
      c.Healthcheck = { ...h, Test: words(h.Test, shown) }
    }
    // An image's ONBUILD triggers, each the Dockerfile line it is
    // (`RUN curl -u …`, `ENV SECRET a b`), which Settings draws under "On build".
    if (Array.isArray(c.OnBuild))
      c.OnBuild = c.OnBuild.map((line) => {
        if (typeof line !== "string") return line
        const read = maskBuildTrigger(line, MASK)
        masked += read.masked
        if (shown) settings += read.masked
        return read.text
      })
    c.Labels = labels(c.Labels, shown)
    return c
  }
  if ("Config" in doc) out.Config = config(doc.Config, true)
  if ("ContainerConfig" in doc) out.ContainerConfig = config(doc.ContainerConfig, false)
  if (masked === 0) return { doc, masked, settings }
  return { doc: out, masked, settings }
}

/**
 * One ONBUILD trigger masked, as the server withholds it
 * (`dockerx.MaskBuildTrigger`): an image keeps it as its Dockerfile wrote it
 * (`ENV SECRET="a b"`, `ENV SECRET=a\ b`, the old `ENV SECRET a b`), so ENV,
 * ARG and LABEL are read by the Dockerfile's rules and a credential is masked
 * whole; any other trigger is a command line. What the server withheld is
 * left and not counted.
 */
export function maskBuildTrigger(line: string, mask: string): { text: string; masked: number } {
  const text = line.trim()
  const space = text.indexOf(" ")
  const verb = space < 0 ? text : text.slice(0, space)
  const kind = verb.toUpperCase()
  if (space < 0 || (kind !== "ENV" && kind !== "ARG" && kind !== "LABEL"))
    return maskCredentials(line, mask)
  // The server's mark for what it withheld is two words; it is one value.
  const body = text
    .slice(space + 1)
    .replace(/^[ \t]+/, "")
    .replaceAll(REDACTED_ENV_VALUE, HELD_MARK)
  const words = dockerfileWords(body)
  if (words.length === 0) return { text: line, masked: 0 }
  const first = body.slice(words[0][0], words[0][1])
  if (kind === "ENV" && !first.includes("=")) {
    // The old form: the name, then everything after it is the value.
    const value = body.slice(words[0][1]).trim()
    if (value === "" || value === mask || value === HELD_MARK) return { text: line, masked: 0 }
    return isSecretEnv(first.replace(/^["']|["']$/g, ""), value)
      ? { text: `${verb} ${first} ${mask}`, masked: 1 }
      : { text: line, masked: 0 }
  }
  let out = ""
  let copied = 0
  let masked = 0
  for (const [from, to] of words) {
    const word = body.slice(from, to)
    const eq = word.indexOf("=")
    if (eq < 0) continue
    const name = word.slice(0, eq)
    const bare = name.replace(/^["']|["']$/g, "")
    const value = word.slice(eq + 1)
    const plain = value.replace(/^["']|["']$/g, "")
    if (!bare || !plain || plain === mask || plain === HELD_MARK) continue
    const secret =
      kind === "LABEL" ? maskLabelValue(bare, value, mask).masked > 0 : isSecretEnv(bare, value)
    if (!secret) continue
    out += `${body.slice(copied, from)}${name}=${mask}`
    copied = to
    masked++
  }
  if (masked === 0) return { text: line, masked: 0 }
  const masking = `${verb} ${out}${body.slice(copied)}`
  return { text: masking.replaceAll(HELD_MARK, REDACTED_ENV_VALUE), masked }
}

/** The withheld mark with no space in it, while a line is cut into words. */
const HELD_MARK = REDACTED_ENV_VALUE.replace(/\s/g, "\u0000")

/**
 * Where each word of an instruction's arguments starts and ends, by the
 * Dockerfile's rules: words part at a space or tab outside quotes, and a
 * backslash keeps the character after it (outside single quotes). One pass.
 */
function dockerfileWords(text: string): [number, number][] {
  const words: [number, number][] = []
  let start = -1
  let quote = ""
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (!quote && (c === " " || c === "\t")) {
      if (start >= 0) words.push([start, i])
      start = -1
      continue
    }
    if (start < 0) start = i
    if (c === "\\" && quote !== "'") i++
    else if (quote) {
      if (c === quote) quote = ""
    } else if (c === '"' || c === "'") quote = c
  }
  if (start >= 0) words.push([start, text.length])
  return words
}

/**
 * A network's inspect document masked as a container's is: its labels, its
 * driver's options and its address driver's options, each read as labels
 * (`maskLabelValue`), which is where a network can carry a credential (a
 * plugin's token, a VPN driver's key). Mirrors `redactRawNetwork` on the
 * server, which withholds the same below system.admin.
 *
 * `settings` counts what the Settings view draws: everything here but the
 * labels Compose and this dashboard write, which Settings leaves to Inspect.
 */
export function maskNetworkInspect(doc: Record<string, unknown>): {
  doc: Record<string, unknown>
  masked: number
  settings: number
} {
  let masked = 0
  let settings = 0
  const labels = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value
    const kept: Record<string, unknown> = {}
    for (const [name, text] of Object.entries(value as Record<string, unknown>)) {
      const read = typeof text === "string" ? maskLabelValue(name, text, MASK) : undefined
      kept[name] = read ? read.text : text
      masked += read?.masked ?? 0
      if (!name.startsWith("com.docker.compose.") && !name.startsWith("io.just-dashboard."))
        settings += read?.masked ?? 0
    }
    return kept
  }
  const out: Record<string, unknown> = { ...doc }
  if ("Labels" in doc) out.Labels = labels(doc.Labels)
  if ("Options" in doc) out.Options = labels(doc.Options)
  const ipam = doc.IPAM
  if (ipam && typeof ipam === "object" && !Array.isArray(ipam)) {
    const i = ipam as Record<string, unknown>
    if ("Options" in i) out.IPAM = { ...i, Options: labels(i.Options) }
  }
  if (masked === 0) return { doc, masked, settings }
  return { doc: out, masked, settings }
}

export type InspectSection = {
  /** The rail's key: a top-level field of the document, or one of the two made here. */
  key: string
  label: string
  /** What a reader goes into it for, in a few words. */
  hint?: string
  value: Json
}

/** The container's own fields — its id, name, image and times — gathered as one section. */
export const SUMMARY = "Container"
/** An image's own fields — its id, tags, digests, size and times — gathered as one section. */
export const IMAGE_SUMMARY = "Image"
/** A network's own fields — its id, name, driver, scope and switches — as one section. */
export const NETWORK_SUMMARY = "Network"
/** The whole document, for a field nobody chose a section for. */
export const EVERYTHING = "Everything"

/** What a kind of document's rail is made of: its own fields' section, the sections it names, where it opens. */
export type InspectScheme = {
  /** The key and label of the section of the document's own scalar fields. */
  summary: string
  summaryHint: string
  /** The sections an operator opens, in the order they are asked about. */
  known: Record<string, string>
  opening: string
  /**
   * Whether a nest with nothing in it (no labels, no options, a `ConfigFrom`
   * that names nothing) stays in the summary rather than taking a section
   * that holds nothing: a network's do, a container's keep the sections they
   * always had.
   */
  foldsBlank?: boolean
}

/** A container's inspect document. */
export const CONTAINER_INSPECT: InspectScheme = {
  summary: SUMMARY,
  summaryHint: "id, name, image, created",
  known: {
    Config: "image, command, environment, labels",
    State: "status, health, exit",
    HostConfig: "limits, ports, restart policy",
    NetworkSettings: "addresses and ports",
    Mounts: "volumes and folders",
    GraphDriver: "the layers on disk",
  },
  opening: "Config",
}

/** An image's: it nests its layers and manifests where a container nests its state. */
export const IMAGE_INSPECT: InspectScheme = {
  summary: IMAGE_SUMMARY,
  summaryHint: "id, tags, digests, size, created",
  known: {
    Config: "command, environment, labels",
    RootFS: "its layers by digest",
    GraphDriver: "the layers on disk",
    Metadata: "when it was last tagged",
    ContainerConfig: "the build's last step",
    Descriptor: "its manifest",
    Manifests: "each platform it holds",
  },
  opening: "Config",
}

/** A network's: its own fields, its driver and switches, are what most visits are for. */
export const NETWORK_INSPECT: InspectScheme = {
  summary: NETWORK_SUMMARY,
  summaryHint: "id, name, driver, scope",
  known: {
    IPAM: "subnets, gateways, ranges",
    Containers: "who is on it, at which address",
    Options: "the driver's options",
    Labels: "who made it, and the operator's own",
    Status: "addresses in use",
    ConfigFrom: "the network its settings come from",
    Peers: "the swarm's nodes on it",
    Services: "the swarm's services on it",
  },
  opening: NETWORK_SUMMARY,
  foldsBlank: true,
}

/** A volume's: its own fields first, since driver, place and age are most of it. */
export const VOLUME_INSPECT: InspectScheme = {
  summary: "Volume",
  summaryHint: "name, driver, path, created",
  known: {
    Options: "what the driver mounts",
    Labels: "who made it",
    Status: "what the driver reports",
    UsageData: "size and references",
    ClusterVolume: "the swarm's view of it",
  },
  opening: "Volume",
}

/**
 * The document as the rail lists it: the document's own scalar fields as
 * one section first, the sections the Engine nests in the order a reader
 * wants them, anything else it nests after them by name, and the whole
 * document last. A field the rail does not name is still under Everything.
 * A scheme that folds blank nests keeps an empty one in the summary.
 */
export function inspectSections(
  doc: Record<string, Json>,
  scheme: InspectScheme = CONTAINER_INSPECT,
): InspectSection[] {
  const summary: Record<string, Json> = {}
  const nested: string[] = []
  for (const [key, value] of Object.entries(doc)) {
    if (nests(value) && !(scheme.foldsBlank && blank(value))) nested.push(key)
    else summary[key] = value
  }
  const known = Object.keys(scheme.known).filter((key) => nested.includes(key))
  const rest = nested.filter((key) => !(key in scheme.known)).sort((a, b) => a.localeCompare(b))
  const sections: InspectSection[] = []
  if (Object.keys(summary).length > 0)
    sections.push({
      key: scheme.summary,
      label: scheme.summary,
      hint: scheme.summaryHint,
      value: summary,
    })
  for (const key of [...known, ...rest])
    sections.push({ key, label: key, hint: scheme.known[key], value: doc[key] })
  sections.push({ key: EVERYTHING, label: EVERYTHING, hint: "the whole document", value: doc })
  return sections
}

/**
 * A field with structure of its own. An array of plain values — `Args` — is
 * read as one fact beside the id and the name rather than as a section.
 */
function nests(value: Json): boolean {
  if (Array.isArray(value)) return value.some((item) => item !== null && typeof item === "object")
  return value !== null && typeof value === "object"
}

/**
 * Nothing but empty values all the way down: `{}`, `[]`, `{"Network": ""}`.
 * Recursion is bounded by the document's depth, which the Engine keeps small.
 */
function blank(value: Json): boolean {
  if (value === null || value === "") return true
  if (Array.isArray(value)) return value.every(blank)
  if (typeof value === "object") return Object.values(value).every(blank)
  return false
}

/** Where the rail opens: the section most visits are for (a container's or an image's configuration). */
export function openingSection(
  sections: InspectSection[],
  scheme: InspectScheme = CONTAINER_INSPECT,
): string {
  return (sections.find((section) => section.key === scheme.opening) ?? sections[0]).key
}

/** How many fields a section holds: keys for an object, items for an array, one for a value. */
export function sizeOf(value: Json): number {
  if (Array.isArray(value)) return value.length
  if (value !== null && typeof value === "object") return Object.keys(value).length
  return 1
}

/**
 * The document narrowed to what matches: a key or a plain value containing
 * the text, with the path down to it. A key that matches keeps everything
 * under it, since the reader asked for that field and not for part of it.
 * Undefined when nothing matches. The text is matched against what is drawn,
 * so a masked credential's real value can never be found by searching for it.
 */
export function filterJson(value: Json, needle: string): Json | undefined {
  const query = needle.trim().toLowerCase()
  if (!query) return value
  return narrow(value, query)
}

function narrow(value: Json, query: string): Json | undefined {
  if (Array.isArray(value)) {
    const kept = value
      .map((item) => narrow(item, query))
      .filter((item): item is Json => item !== undefined)
    return kept.length > 0 ? kept : undefined
  }
  if (value !== null && typeof value === "object") {
    const kept: Record<string, Json> = {}
    for (const [key, child] of Object.entries(value)) {
      if (key.toLowerCase().includes(query)) {
        kept[key] = child
        continue
      }
      const inner = narrow(child, query)
      if (inner !== undefined) kept[key] = inner
    }
    return Object.keys(kept).length > 0 ? kept : undefined
  }
  return String(value).toLowerCase().includes(query) ? value : undefined
}

/** How many plain values a narrowed section still holds, for the rail's count under a filter. */
export function leaves(value: Json | undefined): number {
  if (value === undefined) return 0
  if (Array.isArray(value)) return value.reduce<number>((total, item) => total + leaves(item), 0)
  if (value !== null && typeof value === "object")
    return Object.values(value).reduce<number>((total, item) => total + leaves(item), 0)
  return 1
}

const DIGEST = /^sha256:[0-9a-f]{12,}$/
const HEX = /^[0-9a-f]{12,64}$/
const PATH = /^(\/|\.\/)/
const URL_TEXT = /^[a-z][a-z0-9+.-]*:\/\//i

/**
 * What a string is, for the hue it is drawn in: a path or an address in the
 * hue the console gives a path, an id or digest stepped back, anything else a
 * string. A timestamp or a size keeps its literal text — the document is the
 * Engine's own words, and this tab is where those are read as written.
 */
export function stringKind(text: string): "path" | "digest" | "string" {
  if (PATH.test(text) || URL_TEXT.test(text)) return "path"
  if (DIGEST.test(text) || HEX.test(text)) return "digest"
  return "string"
}
