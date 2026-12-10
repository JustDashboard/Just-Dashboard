/**
 * A network's inspect document read as a settings page: only what is not
 * Docker's own answer, in words. Pure, so `network-settings.test.js` holds
 * each answer still; `network-configuration.tsx` draws it.
 *
 * The document is the Engine's own (`GET /docker/networks/{id}/raw`), masked
 * as the reader chose, so Settings and Inspect read one source and can never
 * disagree about a field.
 */

/** One row of a section: a label in the page's one label column and its value. */
export type NetworkFact = {
  /** Unique within its section, so it is also the row's key. */
  label: string
  value: string
  /** The value is a name, an address or a key as written. */
  mono?: boolean
  /** The label is an option's key as written, drawn as code. */
  rawLabel?: boolean
  /** Why it matters, for the row's tooltip rather than a sentence on the page. */
  hint?: string
}

export type NetworkSettingsReading = {
  addresses: NetworkFact[]
  behaviour: NetworkFact[]
  options: NetworkFact[]
  /** The operator's own labels; Compose's and this dashboard's are Inspect's. */
  labels: [string, string][]
}

type Doc = Record<string, unknown>

const obj = (value: unknown): Doc =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Doc) : {}
const str = (value: unknown): string => (typeof value === "string" ? value : "")

/** Docker's own prefix on a network's driver options. */
const P = "com.docker.network."

export function readNetworkSettings(doc: Doc): NetworkSettingsReading {
  return {
    addresses: addresses(doc),
    behaviour: behaviour(doc),
    options: driverOptions(doc),
    labels: Object.entries(obj(doc.Labels))
      .filter(
        ([name]) =>
          !name.startsWith("com.docker.compose.") && !name.startsWith("io.just-dashboard."),
      )
      .map(([name, value]): [string, string] => [name, str(value)])
      .sort(([a], [b]) => a.localeCompare(b)),
  }
}

/**
 * Each pool by family: the IPv4 ones as Subnet, Gateway, Range and Reserved,
 * the IPv6 ones the same with their family in front, numbered only when a
 * family has more than one. The address driver and its options when it is not
 * Docker's own; IPv6 when it is on without a pool of its own to say so, and
 * IPv4 when it is off (Engine 28's `EnableIPv4: false`).
 */
function addresses(doc: Doc): NetworkFact[] {
  const ipam = obj(doc.IPAM)
  const pools = (Array.isArray(ipam.Config) ? ipam.Config : []).map(obj)
  const six = (pool: Doc) => (str(pool.Subnet) || str(pool.Gateway)).includes(":")
  const facts: NetworkFact[] = []
  for (const [family, list] of [
    ["", pools.filter((pool) => !six(pool))],
    ["IPv6 ", pools.filter(six)],
  ] as const) {
    list.forEach((pool, index) => {
      const n = list.length > 1 ? ` ${index + 1}` : ""
      const label = (word: string) => `${family ? family + word.toLowerCase() : word}${n}`
      const subnet = str(pool.Subnet)
      if (subnet) facts.push({ label: label("Subnet"), value: subnet, mono: true })
      const gateway = str(pool.Gateway)
      if (gateway) facts.push({ label: label("Gateway"), value: gateway, mono: true })
      const range = str(pool.IPRange)
      if (range && range !== subnet)
        facts.push({
          label: label("Range"),
          value: range,
          mono: true,
          hint: "Members are given addresses from this part of the subnet only",
        })
      const reserved = Object.entries(obj(pool.AuxiliaryAddresses))
      if (reserved.length > 0)
        facts.push({
          label: label("Reserved"),
          value: reserved.map(([name, address]) => `${name} ${str(address)}`).join(", "),
          mono: true,
          hint: "Auxiliary addresses: never given to a member",
        })
    })
  }
  const driver = str(ipam.Driver)
  if (driver && driver !== "default")
    facts.push({ label: "IPAM driver", value: driver, mono: true })
  const options = Object.entries(obj(ipam.Options))
  if (options.length > 0)
    facts.push({
      label: "IPAM options",
      value: options.map(([key, value]) => `${key}=${str(value)}`).join(", "),
      mono: true,
    })
  if (doc.EnableIPv6 === true && !pools.some(six)) facts.push({ label: "IPv6", value: "On" })
  if (doc.EnableIPv4 === false) facts.push({ label: "IPv4", value: "Off" })
  return facts
}

/** The driver when not a bridge, the switches that are on, the scope when not this server's. */
function behaviour(doc: Doc): NetworkFact[] {
  const facts: NetworkFact[] = []
  const driver = str(doc.Driver)
  if (driver && driver !== "bridge")
    facts.push(
      driver === "host"
        ? {
            label: "Driver",
            value: "host",
            hint: "Members use the server's own network: no addresses of their own",
          }
        : driver === "null"
          ? { label: "Driver", value: "none", hint: "Members have no network but loopback" }
          : { label: "Driver", value: driver, mono: true },
    )
  if (doc.Internal === true)
    facts.push({
      label: "Internet",
      value: "None (internal)",
      hint: "Docker gives it no route out: its members reach only each other",
    })
  const scope = str(doc.Scope)
  if (scope && scope !== "local") facts.push({ label: "Scope", value: scope })
  // `docker network connect` works on any local network; the flag only lets
  // standalone containers onto a swarm one.
  if (scope === "swarm")
    facts.push({
      label: "Attachable",
      value: doc.Attachable === true ? "Standalone containers too" : "Swarm services only",
    })
  if (doc.Ingress === true)
    facts.push({
      label: "Ingress",
      value: "The swarm's routing mesh",
      hint: "Published ports of swarm services arrive on it",
    })
  if (doc.ConfigOnly === true)
    facts.push({
      label: "Config only",
      value: "A template",
      hint: "Nothing attaches to it; other networks take their settings from it",
    })
  const from = str(obj(doc.ConfigFrom).Network)
  if (from) facts.push({ label: "Settings from", value: from, mono: true })
  return facts
}

/** What a gateway mode means, in words. */
const GATEWAY_MODE: Record<string, string> = {
  routed: "Routed, no NAT",
  "nat-unprotected": "NAT, every port reachable",
  isolated: "Isolated, no gateway",
}

/**
 * The driver's options that are not its defaults, in words where they are
 * known: the default bridge's `docker0`, a user bridge's `br-<id>`, members
 * reaching each other, NAT out, ports published on every address and an MTU
 * of 1500 are the expected answers and say nothing. Anything unknown is as
 * written.
 */
function driverOptions(doc: Doc): NetworkFact[] {
  const options = obj(doc.Options)
  const id = str(doc.Id)
  const defaultBridge =
    options[`${P}bridge.default_bridge`] === "true" ||
    (str(doc.Name) === "bridge" && str(doc.Driver) === "bridge")
  const device = defaultBridge ? "docker0" : `br-${id.slice(0, 12)}`
  const facts: NetworkFact[] = []
  for (const [key, raw] of Object.entries(options)) {
    const value = str(raw)
    const fact = optionFact(key, value, device)
    if (fact) facts.push(fact)
  }
  return facts
}

function optionFact(key: string, value: string, device: string): NetworkFact | undefined {
  switch (key) {
    case `${P}bridge.default_bridge`:
    case `${P}enable_ipv4`:
    case `${P}enable_ipv6`:
      // The name and the two switches say these.
      return undefined
    case `${P}bridge.name`:
      return value && value !== device ? { label: "Device", value, mono: true } : undefined
    case `${P}driver.mtu`:
      return value && value !== "1500" && value !== "0" ? { label: "MTU", value } : undefined
    case `${P}bridge.enable_icc`:
      return value === "false"
        ? {
            label: "Between members",
            value: "Blocked",
            hint: "Inter-container communication is off: members cannot reach each other",
          }
        : undefined
    case `${P}bridge.enable_ip_masquerade`:
      return value === "false"
        ? {
            label: "NAT",
            value: "Off",
            hint: "No masquerade: members' traffic leaves with their own addresses, so the internet does not answer it",
          }
        : undefined
    case `${P}bridge.host_binding_ipv4`:
      return value && value !== "0.0.0.0"
        ? { label: "Ports published on", value, mono: true }
        : undefined
    case `${P}bridge.gateway_mode_ipv4`:
    case `${P}bridge.gateway_mode_ipv6`:
      return value && value !== "nat"
        ? {
            label: key.endsWith("ipv6") ? "IPv6 gateway mode" : "IPv4 gateway mode",
            value: GATEWAY_MODE[value] ?? value,
          }
        : undefined
    case `${P}bridge.inhibit_ipv4`:
      return value === "true"
        ? {
            label: "Bridge address",
            value: "None on the host",
            hint: "The bridge takes no IPv4 address: the gateway is somewhere else",
          }
        : undefined
    case `${P}container_iface_prefix`:
      return value ? { label: "Interface prefix", value, mono: true } : undefined
    case `${P}bridge.trusted_host_interfaces`:
      return value ? { label: "Trusted interfaces", value, mono: true } : undefined
    case `${P}driver.overlay.vxlanid_list`:
      return value ? { label: "VXLAN ids", value, mono: true } : undefined
    case "encrypted":
      return { label: "Encrypted", value: "Yes" }
    case "parent":
      return value
        ? { label: "Parent", value, mono: true, hint: "The server's interface it is carried on" }
        : undefined
    case "macvlan_mode":
      return value && value !== "bridge" ? { label: "Mode", value } : undefined
    case "ipvlan_mode":
      return value && value !== "l2" ? { label: "Mode", value: value.toUpperCase() } : undefined
    case "ipvlan_flag":
      return value && value !== "bridge" ? { label: "Flag", value } : undefined
    default:
      return { label: key, value, mono: true, rawLabel: true }
  }
}

/** A compose network's block, at the file's line numbers. */
export type NetworkExcerpt = {
  lines: string[]
  /** The file's line number of the first line, counting from 1. */
  start: number
  /** Declared `external`: compose uses a network made elsewhere. */
  external: boolean
}

const indentOf = (line: string) => line.length - line.trimStart().length
const unquote = (text: string) => text.trim().replace(/^["']|["']$/g, "")

/**
 * The block under a compose file's top-level `networks:` for one of its
 * networks: by its key, which is what `com.docker.compose.network` names, or
 * failing that by a `name:` inside a block, which is how a network declared
 * under one key and made (or found, when `external`) under another is
 * written. Undefined when the file does not declare it, as with the implicit
 * `default` network compose makes without a word in the file.
 *
 * One pass over the lines per lookup, each line read by anchored patterns
 * with no backtracking between them, so a long file costs its length.
 */
export function networkExcerpt(
  content: string,
  key: string,
  name?: string,
): NetworkExcerpt | undefined {
  const lines = content.split("\n")
  const top = lines.findIndex((line) => /^networks:\s*(#.*)?$/.test(line.trimEnd()))
  if (top < 0) return undefined
  // Every child of `networks:` as [first line, last line].
  const blocks: { key: string; from: number; to: number }[] = []
  let childIndent = -1
  for (let i = top + 1; i < lines.length; i++) {
    const line = lines[i]
    const body = line.trim()
    // A comment may stand at any indent, so only a key or a value ends a block.
    if (!body || body.startsWith("#")) continue
    const indent = indentOf(line)
    if (indent === 0) break
    if (childIndent < 0) childIndent = indent
    if (indent < childIndent) break
    if (indent === childIndent) {
      blocks.push({ key: unquote(body.replace(/:.*$/, "")), from: i, to: i })
      continue
    }
    if (blocks.length > 0) blocks[blocks.length - 1].to = i
  }
  const byKey = blocks.find((block) => block.key === key)
  const byName =
    !byKey && name
      ? blocks.find((block) =>
          lines.slice(block.from + 1, block.to + 1).some((line) => {
            const named = /^\s+name:(.*)$/.exec(line)
            return named !== null && unquote(named[1].replace(/\s#.*$/, "")) === name
          }),
        )
      : undefined
  const found = byKey ?? byName
  if (!found) return undefined
  const block = lines.slice(found.from, found.to + 1)
  return {
    lines: block,
    start: found.from + 1,
    // `external: true`, its flow form on the key's own line, or the old
    // `external:` over a `name:`.
    external: block.some((line, index) =>
      index === 0
        ? line.includes("{") && /external:\s*true/.test(line)
        : /^\s+external:\s*(true|\{|$)/.test(line),
    ),
  }
}
