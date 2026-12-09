import type { ContainerSpec } from "@/lib/types"
import { bytes, duration } from "@/lib/format"
import {
  REDACTED_ENV_VALUE,
  clientsIn,
  isSecretEnvKey,
  isSecretFlag,
  isSecretLabel,
  maskCredentials,
} from "@/components/docker/container-env"
import { MASK } from "@/components/docker/inspect"

/**
 * The Configuration tab's readings, pure so `container-settings.test.js` can
 * hold each answer still: the inspect document read as settings, a compose
 * service's block cut out of its file, and the replacement specification
 * checked before it is previewed.
 */

/** One fact on the Settings view. A tone only where the answer is not the expected one. */
export type SettingFact = {
  label: string
  value: string
  mono?: boolean
  tone?: "warning" | "danger"
}

export type HealthReading =
  { disabled: true } | { disabled: false; command: string; shell: boolean; rhythm: string }

export type SettingsReading = {
  /** What the container runs, as one command line. */
  command: string
  runs: SettingFact[]
  health?: HealthReading
  limits: SettingFact[]
  network: SettingFact[]
  security: SettingFact[]
  logging?: SettingFact
  /** The container's labels without compose's own, by name. */
  labels: [string, string][]
}

type Doc = Record<string, unknown>

const obj = (value: unknown): Doc =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Doc) : {}
const str = (value: unknown): string => (typeof value === "string" ? value : "")
const num = (value: unknown): number => (typeof value === "number" ? value : 0)
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []

/** Docker's own answer for each, which the view leaves unsaid. */
const DEFAULT_SHM = 64 * 1024 * 1024
const LIFTED_MEMORY = 2 ** 50
const DEFAULT_STOP = new Set(["", "SIGTERM", "15", "TERM"])
const COMPOSE_LABEL = "com.docker.compose."

/** A duration Docker keeps in nanoseconds, in the product's words; zero is Docker's default. */
function nanos(value: number, fallback: number): string {
  return duration(value > 0 ? Math.round(value / 1e9) : fallback)
}

/**
 * Argv as the one command line a shell would run it from: a word with a
 * space or a character the shell reads quoted, so `sh -c 'npm start'` does
 * not read as four words. What the server withheld reads as it was sent.
 */
export function shellLine(words: string[]): string {
  return words
    .map((word) =>
      word === ""
        ? "''"
        : word === REDACTED_ENV_VALUE || /^[\w@%+=:,./-]+$/.test(word)
          ? word
          : `'${word.replace(/'/g, "'\\''")}'`,
    )
    .join(" ")
}

/**
 * The health check as the container has it, image's or its own. Docker's
 * marker words stay out of the command: CMD-SHELL's line is run by a shell,
 * CMD's words are the argv.
 */
export function healthOf(check: unknown): HealthReading | undefined {
  const test = strings(obj(check).Test)
  if (test.length === 0) return undefined
  if (test[0] === "NONE") return { disabled: true }
  const c = obj(check)
  const shell = test[0] === "CMD-SHELL"
  const words = test[0] === "CMD" || shell ? test.slice(1) : test
  const command = shell ? words.join(" ") : shellLine(words)
  const retries = num(c.Retries) || 3
  const start = num(c.StartPeriod)
  const rhythm = [
    `every ${nanos(num(c.Interval), 30)}`,
    `${nanos(num(c.Timeout), 30)} timeout`,
    `${retries} ${retries === 1 ? "try" : "tries"}`,
    ...(start > 0 ? [`${nanos(start, 0)} to start`] : []),
  ].join(" · ")
  return { disabled: false, command, shell, rhythm }
}

/**
 * The inspect document (masked as the reader chose) as the settings it
 * holds. Only facts with an answer
 * worth saying: a working directory of `/`, no limit, Docker's own shared
 * memory and stop signal are left out, and a setting that widens what the
 * container can do to the server carries its tone.
 */
export function readSettings(
  doc: Doc,
  detail: { id: string; inspected?: boolean; cpuLimit?: number },
): SettingsReading {
  const config = obj(doc.Config)
  const host = obj(doc.HostConfig)

  // The image is on the page's identity line, so it is not said again here.
  const runs: SettingFact[] = []
  const workdir = str(config.WorkingDir)
  if (workdir && workdir !== "/") runs.push({ label: "Working dir", value: workdir, mono: true })
  const user = str(config.User)
  if (user) runs.push({ label: "User", value: user, mono: true })
  const hostname = str(config.Hostname)
  // Docker names a container's host after the first twelve of its id.
  if (hostname && hostname !== detail.id.slice(0, 12))
    runs.push({ label: "Hostname", value: hostname, mono: true })
  const stop = str(config.StopSignal)
  if (!DEFAULT_STOP.has(stop)) runs.push({ label: "Stop signal", value: stop, mono: true })
  if (host.Init === true) runs.push({ label: "Init", value: "tini as PID 1" })

  const limits: SettingFact[] = []
  // A figure past any machine is a limit lifted in place, which Docker's
  // update can only do that way (backend dockerx/limits.go): none.
  const lifted = num(host.Memory) >= LIFTED_MEMORY
  const memory = lifted ? 0 : num(host.Memory)
  if (memory > 0) limits.push({ label: "Memory", value: bytes(memory) })
  const reservation = num(host.MemoryReservation)
  if (reservation > 0) limits.push({ label: "Reserved", value: bytes(reservation) })
  const swap = lifted ? 0 : num(host.MemorySwap)
  if (swap === -1) limits.push({ label: "Swap", value: "unlimited" })
  else if (swap > 0 && swap !== 2 * memory)
    limits.push({ label: "Memory + swap", value: bytes(swap) })
  const nano = num(host.NanoCpus)
  const quota = num(host.CpuQuota)
  const period = num(host.CpuPeriod) || 100_000
  // The backend's reading where it made one: it knows the machine's cores,
  // and a --cpus of every core is a limit lifted in place, not one of every
  // core (backend dockerx/limits.go).
  const cpus = detail.inspected
    ? (detail.cpuLimit ?? 0)
    : nano > 0
      ? nano / 1e9
      : quota > 0
        ? quota / period
        : 0
  if (cpus > 0) limits.push({ label: "CPUs", value: String(Number(cpus.toFixed(2))) })
  const cpuset = str(host.CpusetCpus)
  if (cpuset) limits.push({ label: "Cores", value: cpuset, mono: true })
  const pids = num(host.PidsLimit)
  if (pids > 0) limits.push({ label: "Processes", value: String(pids) })
  const shm = num(host.ShmSize)
  if (shm > 0 && shm !== DEFAULT_SHM) limits.push({ label: "Shared memory", value: bytes(shm) })
  if (host.OomKillDisable === true)
    limits.push({ label: "Out of memory", value: "never killed", tone: "warning" })

  const network: SettingFact[] = []
  const mode = str(host.NetworkMode)
  if (mode === "host")
    network.push({ label: "Mode", value: "host — the server's own network", tone: "warning" })
  else if (mode === "none") network.push({ label: "Mode", value: "none" })
  else if (mode.startsWith("container:"))
    network.push({ label: "Mode", value: `shares ${mode.slice(10, 22)}`, mono: true })
  const dns = strings(host.Dns)
  if (dns.length) network.push({ label: "DNS", value: dns.join(", "), mono: true })
  const extra = strings(host.ExtraHosts)
  if (extra.length) network.push({ label: "Extra hosts", value: extra.join(", "), mono: true })

  const security: SettingFact[] = []
  if (host.Privileged === true)
    security.push({ label: "Privileged", value: "yes — full host access", tone: "danger" })
  const add = strings(host.CapAdd)
  if (add.length)
    security.push({ label: "Capabilities", value: add.join(", "), mono: true, tone: "warning" })
  const drop = strings(host.CapDrop)
  if (drop.length) security.push({ label: "Dropped", value: drop.join(", "), mono: true })
  const devices = Array.isArray(host.Devices) ? host.Devices.map((d) => str(obj(d).PathOnHost)) : []
  if (devices.filter(Boolean).length)
    security.push({
      label: "Devices",
      value: devices.filter(Boolean).join(", "),
      mono: true,
      tone: "warning",
    })
  const opts = strings(host.SecurityOpt)
  if (opts.length)
    security.push({
      label: "Options",
      value: opts.join(", "),
      mono: true,
      tone: opts.some((o) => o.includes("unconfined")) ? "warning" : undefined,
    })
  for (const [key, label] of [
    ["PidMode", "Processes"],
    ["IpcMode", "IPC"],
    ["UsernsMode", "User namespace"],
  ] as const)
    if (str(host[key]) === "host")
      security.push({ label, value: "the server's own", tone: "warning" })
  if (host.ReadonlyRootfs === true) security.push({ label: "Root filesystem", value: "read-only" })

  const log = obj(host.LogConfig)
  const driver = str(log.Type)
  const options = Object.entries(obj(log.Config)).map(([k, v]) => `${k} ${str(v)}`)
  const logging =
    driver && (driver !== "json-file" || options.length)
      ? { label: "Driver", value: [driver, ...options].join(" · "), mono: true }
      : undefined

  const labels = Object.entries(obj(config.Labels))
    .filter(([name]) => !name.startsWith(COMPOSE_LABEL))
    .map(([name, value]): [string, string] => [name, str(value)])
    .sort(([a], [b]) => a.localeCompare(b))

  return {
    // From the document, so a credential on the command line is masked as
    // Inspect masks it until Reveal.
    command: shellLine([...strings(config.Entrypoint), ...strings(config.Cmd)]),
    runs,
    health: healthOf(config.Healthcheck),
    limits,
    network,
    security,
    logging,
    labels,
  }
}

/* ------------------------------------------------------------- compose -- */

export type ServiceExcerpt = {
  /** The service's lines, its own key first. */
  lines: string[]
  /** The file's line number of the first. */
  start: number
}

const indentOf = (line: string) => line.length - line.trimStart().length

/**
 * One service's block from a compose file, by indentation as compose files
 * are written: the `services:` key, the service's key at its first child
 * indent, and every line after it until one stands at that indent or less.
 * Trailing blank lines and comments belong to the next block.
 */
export function serviceExcerpt(content: string, service: string): ServiceExcerpt | undefined {
  const lines = content.split("\n")
  const top = lines.findIndex((line) => /^services:\s*(#.*)?$/.test(line.trimEnd()))
  if (top < 0) return undefined
  let childIndent = -1
  let from = -1
  for (let i = top + 1; i < lines.length; i++) {
    const line = lines[i]
    const body = line.trim()
    if (!body || body.startsWith("#")) continue
    const indent = indentOf(line)
    if (indent === 0) break
    if (childIndent < 0) childIndent = indent
    if (indent !== childIndent) continue
    const key = body.replace(/:.*$/, "").replace(/^["']|["']$/g, "")
    if (key === service) {
      from = i
      break
    }
  }
  if (from < 0) return undefined
  let to = from + 1
  let last = from
  for (; to < lines.length; to++) {
    const line = lines[to]
    const body = line.trim()
    // A comment may stand at any indent, so only a key or a value ends the block.
    if (!body || body.startsWith("#")) continue
    if (indentOf(line) <= childIndent) break
    last = to
  }
  return { lines: lines.slice(from, last + 1), start: from + 1 }
}

/** One entry of a compose file's top-level `volumes:`, cut as a service's block is. */
export type VolumeExcerpt = ServiceExcerpt & {
  /** Its key under `volumes:`. */
  key: string
  /** The Docker volume's name when the entry gives one (`name:`), which wins over the key. */
  name?: string
  /** Declared `external`: made outside compose, which only mounts it. */
  external: boolean
}

/** A key as written: quotes and an anchor (`pgdata: &vol`) are not part of it. */
const keyOf = (body: string) =>
  body
    .slice(0, body.indexOf(":"))
    .trim()
    .replace(/^["']|["']$/g, "")
const valueOf = (body: string) =>
  body
    .slice(body.indexOf(":") + 1)
    .replace(/(^|\s)#.*$/, "")
    .trim()
    .replace(/^["']|["']$/g, "")

/**
 * Every entry of a compose file's top-level `volumes:` in one pass, cut by
 * indentation as `serviceExcerpt` cuts a service: the key at the first child
 * indent and every line under it, trailing blank lines and comments left to
 * the next. Its own `name:` and `external:` are read at the entry's child
 * indent; `external:` with a body (the old `external: {name: …}` form) is
 * external, and its `name:` under it is the volume's.
 */
export function volumeEntries(content: string): VolumeExcerpt[] {
  const lines = content.split("\n")
  const top = lines.findIndex((line) => /^volumes:\s*(#.*)?$/.test(line.trimEnd()))
  if (top < 0) return []
  const entries: VolumeExcerpt[] = []
  let childIndent = -1
  let current: VolumeExcerpt | undefined
  // The entry's last line that is not blank or a comment, and its body's indent.
  let last = -1
  let inner = -1
  // Inside an `external:` that has a body, its `name:` is the volume's.
  let externalIndent = -1
  const close = () => {
    if (current) entries.push({ ...current, lines: lines.slice(current.start - 1, last + 1) })
    current = undefined
  }
  for (let i = top + 1; i < lines.length; i++) {
    const line = lines[i]
    const body = line.trim()
    if (!body || body.startsWith("#")) continue
    const indent = indentOf(line)
    if (indent === 0) break
    if (childIndent < 0) childIndent = indent
    if (indent < childIndent) break
    if (indent === childIndent) {
      close()
      if (!body.includes(":")) continue
      current = { key: keyOf(body), lines: [], start: i + 1, external: false }
      last = i
      inner = -1
      externalIndent = -1
      continue
    }
    if (!current) continue
    last = i
    if (inner < 0) inner = indent
    if (externalIndent >= 0 && indent <= externalIndent) externalIndent = -1
    if (!body.includes(":")) continue
    const key = keyOf(body)
    if (indent === inner && key === "external") {
      const value = valueOf(body)
      current.external = value === "" || /^(true|yes|on)$/i.test(value) || value.startsWith("{")
      if (value === "") externalIndent = indent
      const flow = /\bname:\s*["']?([^"',}\s]+)/.exec(value)
      if (flow) current.name = flow[1]
    } else if (key === "name" && (indent === inner || externalIndent >= 0)) {
      current.name = valueOf(body) || undefined
    }
  }
  close()
  return entries
}

/** One volume's entry from a compose file's top-level `volumes:`, by its key. */
export function volumeExcerpt(content: string, key: string): VolumeExcerpt | undefined {
  return volumeEntries(content).find((entry) => entry.key === key)
}

/**
 * The entry a Docker volume is in a project's file: by the key compose
 * labelled it with, else by the name the entry gives it, else — an external
 * one without a name, or one compose named itself — by the key the name is
 * made from (`<project>_<key>`).
 */
export function volumeEntryFor(
  content: string,
  volume: { name: string; key?: string; project?: string },
): VolumeExcerpt | undefined {
  const entries = volumeEntries(content)
  if (volume.key) return entries.find((entry) => entry.key === volume.key)
  return (
    entries.find((entry) => entry.name === volume.name) ??
    entries.find(
      (entry) =>
        !entry.name &&
        (entry.external
          ? entry.key === volume.name
          : volume.project !== undefined && `${volume.project}_${entry.key}` === volume.name),
    )
  )
}

/** A variable's name or a label's, by its shape: a label is dotted. */
const secretName = (name: string) =>
  name.includes(".") ? isSecretLabel(name) : isSecretEnvKey(name)

/** A value that only names a variable to be filled in, which says nothing of what it holds. */
const REFERENCE = /^["']?\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)["']?$/

/** A flag and its value as two quoted items of a flow list: `"--requirepass", "value"`. */
const FLAG_ITEM = /(["'])(--?[A-Za-z][\w.-]*)\1(\s*,\s*)(["'])([^"']*)\4/g

/**
 * Masks the credentials in compose lines, as the Environment tab and Inspect
 * do: a `KEY: value` or `- KEY=value` under a credential's name (a block
 * scalar's lines with it), a URL's password anywhere, and the value of a flag
 * that takes one or of a named client's password flag (`redis-cli`, `-a`) on
 * a command line, in one line, as the item after it in a flow list, or as
 * the list item after it. A value that only names a variable
 * (`${DB_PASSWORD}`) is left: it says where the password is, not what it is.
 */
export function maskComposeLines(lines: string[]): { lines: string[]; masked: number } {
  let masked = 0
  // A client named anywhere in the block, as an argv's words name it.
  const clients = clientsIn(lines.join("\n"))
  const takesSecret = (flag: string) =>
    isSecretFlag(flag) || clients.some((each) => each.flag === flag && !each.attachedOnly)
  // A block scalar under a credential's name: its lines run while indented past it.
  let blockIndent = -1
  // The list item after a lone `- --requirepass` is its value.
  let flagged = false
  const out = lines.map((line) => {
    const body = line.trim()
    if (blockIndent >= 0) {
      if (!body || indentOf(line) > blockIndent)
        return body ? `${" ".repeat(indentOf(line))}${MASK}` : line
      blockIndent = -1
    }
    const item = /^(\s*-\s+)(["']?)(.*?)\2\s*$/.exec(line)
    if (flagged && item && !item[3].startsWith("-") && !REFERENCE.test(item[3])) {
      flagged = false
      masked++
      return `${item[1]}${item[2]}${MASK}${item[2]}`
    }
    flagged = Boolean(
      item && /^--?[A-Za-z]/.test(item[3]) && !item[3].includes("=") && takesSecret(item[3]),
    )

    const listed = /^(\s*-\s*["']?)([A-Za-z_][A-Za-z0-9_.-]*)=(.+?)(["']?\s*)$/.exec(line)
    if (listed && secretName(listed[2]) && !REFERENCE.test(listed[3])) {
      masked++
      return `${listed[1]}${listed[2]}=${MASK}${listed[4]}`
    }
    const mapped = /^(\s+)(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\2(:\s+)(\S.*)$/.exec(line)
    if (mapped && secretName(mapped[3]) && !REFERENCE.test(mapped[5].replace(/\s+#.*$/, ""))) {
      masked++
      if (/^[|>]/.test(mapped[5])) {
        blockIndent = mapped[1].length
        return line
      }
      return `${mapped[1]}${mapped[2]}${mapped[3]}${mapped[2]}${mapped[4]}${MASK}`
    }
    const read = maskCredentials(line, MASK, clients)
    masked += read.masked
    return read.text.replace(
      FLAG_ITEM,
      (whole, q: string, flag: string, comma: string, q2, value) => {
        if (!takesSecret(flag) || value === MASK || REFERENCE.test(value)) return whole
        masked++
        return `${q}${flag}${q}${comma}${q2}${MASK}${q2}`
      },
    )
  })
  return { lines: out, masked }
}

export type YamlPiece = { text: string; kind: "key" | "punct" | "value" | "comment" | "plain" }

/** A compose line in the code palette: the key, its colon, the value, a comment. */
export function yamlPieces(line: string): YamlPiece[] {
  const match = /^(\s*)(-\s+)?([^\s#:][^:#]*?|"[^"]*"|'[^']*')(:)(\s|$)(.*)$/.exec(line)
  const rest = (text: string): YamlPiece[] => {
    const hash = text.search(/(^|\s)#/)
    if (hash < 0) return text ? [{ text, kind: "value" }] : []
    return [
      ...(text.slice(0, hash) ? [{ text: text.slice(0, hash), kind: "value" as const }] : []),
      { text: text.slice(hash), kind: "comment" },
    ]
  }
  if (!match) {
    const item = /^(\s*)(-\s+)(.*)$/.exec(line)
    if (item) return [{ text: item[1] + item[2], kind: "punct" }, ...rest(item[3])]
    if (line.trim().startsWith("#")) return [{ text: line, kind: "comment" }]
    return [{ text: line, kind: "plain" }]
  }
  const [, indent, dash = "", key, colon, space, value] = match
  return [
    { text: indent + dash, kind: "punct" },
    { text: key, kind: "key" },
    { text: colon + space, kind: "punct" },
    ...rest(value),
  ]
}

/* ------------------------------------------------------------ the spec -- */

/**
 * The draft read as a specification the server will take, or the one line
 * that says why not. The server refuses each of these, or keeps its own
 * (the name, and whether the replacement starts); saying it here keeps
 * Preview from being the way to find out.
 */
export function readDraft(
  text: string,
  original: ContainerSpec,
): { spec: ContainerSpec; error?: undefined } | { spec?: undefined; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    // The editor underlines the place; the line says only where it is.
    const at = /line (\d+) column (\d+)/.exec(err instanceof Error ? err.message : "")
    return { error: at ? `Not valid JSON at line ${at[1]}, column ${at[2]}.` : "Not valid JSON." }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { error: "The specification is one JSON object." }
  const spec = parsed as ContainerSpec
  if (typeof spec.image !== "string" || !spec.image.trim())
    return { error: "An image is required." }
  if (!spec.limits || typeof spec.limits !== "object" || Array.isArray(spec.limits))
    return { error: "Limits are required; {} for none." }
  if (spec.name !== original.name)
    return { error: `Keep the name ${original.name}; rename it from the header.` }
  // The replacement runs if the container runs and stays stopped if not,
  // whatever the draft says (backend RecreateOptions.KeepRunState).
  if (spec.start !== original.start)
    return {
      error: `Keep start as ${original.start}; a replacement runs as the container does. Start or stop it from the header.`,
    }
  return { spec }
}

/** The longest a replacement waits on the old container's stop: the request's quarter hour less a minute (backend dockerx stopWait). */
const LONGEST_STOP_WAIT = 14 * 60

/** A stop's wait in words: seconds under two minutes, minutes under two hours, then hours. */
function waitWords(seconds: number): string {
  if (seconds < 120) return `${seconds} seconds`
  if (seconds < 7200) return `${Math.round(seconds / 60)} minutes`
  return `${Math.round(seconds / 3600)} hours`
}

/**
 * The confirm's word on the old container's stop, only when it is long
 * enough to be taken for a replacement that hangs: a stop timeout past a
 * minute, or as long as it takes (-1), which the replacement honours up to
 * its own deadline. One that asks for longer than that is told it is not
 * given all of it.
 */
export function stopWaitLine(seconds: number | undefined): string | undefined {
  if (seconds === undefined || (seconds >= 0 && seconds <= 60)) return undefined
  const given = waitWords(seconds < 0 ? LONGEST_STOP_WAIT : Math.min(seconds, LONGEST_STOP_WAIT))
  if (seconds < 0)
    return `It asks to be waited for as long as it takes to stop, and is given up to ${given}.`
  if (seconds > LONGEST_STOP_WAIT)
    return `It asks for ${waitWords(seconds)} to stop, and is given up to ${given}.`
  return `It is given up to ${given} to stop, as it asks.`
}
