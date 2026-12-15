import type { Page, Route } from "@playwright/test"
import { mockHostLogs } from "./host-logs-fixture"

/**
 * What Intrusion and SSH read, mocked from the shapes the backend writes: a
 * host with fail2ban, CrowdSec and Suricata all running, and an sshd whose
 * forwarding directives were left in the states a loosened server has them in
 * (so the jump-host preset has four values to stage).
 *
 * Addresses are documentation ranges (RFC 5737, RFC 3849) and the autonomous
 * systems are the documentation block (RFC 5398); the countries are only the
 * flags a table is drawn with. Nothing here is a real host or a real attacker.
 */

export type Mutation = { method: string; path: string; body: unknown }

const now = new Date()
export const iso = (minutesAgo: number) =>
  new Date(now.getTime() - minutesAgo * 60_000).toISOString()

/** An instant exactly as `iso` writes it, and nothing else (a day, a CVE year). */
const ISO_INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/

/**
 * A body with every instant moved on by the time since this module loaded,
 * so a decision that ends "in 3h" does so when it is served, not when the
 * worker started: a worker lives for a whole run, and an end that aged from
 * "in 20m" to "in 9m" or past it changed the widths a table is drawn at.
 */
export function fresh<T>(body: T): T {
  if (body === undefined) return body
  const moved = Date.now() - now.getTime()
  return JSON.parse(
    JSON.stringify(body, (_key, value: unknown) =>
      typeof value === "string" && ISO_INSTANT.test(value)
        ? new Date(Date.parse(value) + moved).toISOString()
        : value,
    ),
  ) as T
}

/** The remaining time of a decision, in CrowdSec's own `3h59m12s` spelling. */
const left = (hours: number, minutes = 0) => `${hours}h${minutes}m0s`
const until = (hours: number, minutes = 0) => iso(-(hours * 60 + minutes))

const admin = {
  authenticated: true,
  needsTotp: false,
  needsEnrollment: false,
  require2fa: false,
  capabilities: [
    "read",
    "service.control",
    "file.write",
    "terminal",
    "destructive",
    "system.admin",
  ],
  user: {
    id: 1,
    username: "operator",
    role: "admin",
    totpEnabled: true,
    disabled: false,
    mustChangePassword: false,
    lastLoginAt: iso(60),
    createdAt: iso(60 * 24 * 30),
  },
}

/** An account that may read the section and change nothing in it. */
export const viewer = {
  ...admin,
  capabilities: ["read"],
  user: { ...admin.user, username: "viewer", role: "readonly" },
}

const exposure = {
  grade: "tailscale",
  summary: "Reachable only from your tailnet. Nothing is exposed to the internet.",
  allowlist: ["100.64.0.0/10"],
  interfaces: ["tailscale0"],
  tailscaleIp: "100.110.34.31",
  client: "100.110.34.9",
}

const posture = {
  status: "warning",
  checkedAt: iso(2),
  checks: 7,
  skipped: [],
  findings: [
    {
      id: "ssh.password-auth",
      level: "warning",
      area: "ssh",
      title: "SSH accepts passwords",
      detail: "PasswordAuthentication is yes, and 1 account(s) already have an authorized key.",
      advice: "Turn it off and use keys.",
      fix: "ssh.passwordauthentication=no",
      fixLabel: "Turn off passwords",
    },
  ],
}

const firewall = {
  backend: "ufw",
  available: true,
  enabled: true,
  defaultPolicy: "deny (incoming), allow (outgoing), disabled (routed)",
  policy: { incoming: "deny", outgoing: "allow", routed: "disabled" },
  logging: "low",
  capabilities: {
    editable: true,
    toggle: true,
    defaultPolicy: true,
    logging: true,
    reset: true,
    profiles: true,
  },
  rules: [],
}

export const jails = {
  available: true,
  running: true,
  version: "1.0.2",
  since: iso(60 * 24 * 2),
  logTarget: "/var/log/fail2ban.log",
  jails: [
    {
      name: "sshd",
      currentlyFailed: 3,
      totalFailed: 812,
      currentlyBanned: 2,
      totalBanned: 41,
      bannedIps: ["203.0.113.9", "198.51.100.4"],
      fileList: ["/var/log/auth.log"],
      banTime: 7200,
      findTime: 600,
      maxRetry: 5,
    },
  ],
}

/** The sshd jail's two bans with their times, as `banip --with-time` gives them. */
export const sshdBans = {
  jail: "sshd",
  bans: [
    { ip: "203.0.113.9", since: iso(40), until: iso(40 - 120) },
    { ip: "198.51.100.4", since: iso(95), until: iso(95 - 120) },
  ],
}

/**
 * Debian 12 as shipped on a host with no rsyslog: the sshd jail names
 * /var/log/auth.log, which is not there, and fail2ban will not start.
 */
export const fail2banMissingLog = {
  available: true,
  running: false,
  version: "1.0.2",
  jails: [],
  error: "Failed to access socket path: /var/run/fail2ban/fail2ban.sock. Is fail2ban running?",
  fault: {
    unit: "failed",
    reason: "missing-log",
    jail: "sshd",
    said: "ERROR   Failed during configuration: Have not found any log file for sshd jail",
    journal: true,
  },
}

/** fail2ban on Rocky 9, where it is EPEL's and EPEL is not set up. */
export const fail2banOnRocky = {
  available: false,
  running: false,
  jails: [],
  install: {
    family: "rhel",
    packages: ["epel-release", "fail2ban"],
    command: "dnf install -y epel-release && dnf install -y fail2ban",
    epel: true,
  },
}

const offenders = {
  total: 60,
  bans: 41,
  unbans: 19,
  offenders: [
    { ip: "203.0.113.9", bans: 11, jails: ["sshd"], first: iso(60 * 24 * 6), last: iso(30) },
  ],
  byJail: { sshd: 41 },
  perDay: [
    { day: "2026-10-04", count: 12 },
    { day: "2026-10-05", count: 20 },
    { day: "2026-10-06", count: 9 },
  ],
  since: iso(60 * 24 * 6),
}

type Decision = {
  id: number
  origin: string
  scenario: string
  scope: string
  value: string
  type: string
  duration: string
  until?: string
  alertId: number
  country?: string
  as?: string
}

const decision = (
  id: number,
  origin: string,
  scenario: string,
  value: string,
  remaining: [number, number],
  extra: Partial<Decision> = {},
): Decision => ({
  id,
  origin,
  scenario,
  scope: value.includes("/") ? "Range" : "Ip",
  value,
  type: "ban",
  duration: left(...remaining),
  until: until(...remaining),
  alertId: id + 100,
  ...extra,
})

/** Eight decisions: three made here, five from the community list. */
export const crowdsec = {
  installed: true,
  active: true,
  decisions: [
    decision(11, "crowdsec", "crowdsecurity/ssh-bf", "203.0.113.9", [3, 12], {
      country: "RO",
      as: "AS64496 Example Hosting",
    }),
    decision(12, "crowdsec", "crowdsecurity/ssh-slow-bf", "198.51.100.4", [1, 40], {
      country: "DE",
      as: "AS64497 Example Transit",
    }),
    decision(13, "cscli", "manual 'ban' from 'operator'", "192.0.2.77", [22, 5]),
    decision(14, "CAPI", "crowdsecurity/http-probing", "203.0.113.141", [150, 20], {
      country: "CN",
      as: "AS64498 Example Telecom",
    }),
    decision(15, "CAPI", "crowdsecurity/ssh-bf", "198.51.100.200", [96, 3], {
      country: "RU",
      as: "AS64499 Example Broadband",
    }),
    decision(16, "CAPI", "crowdsecurity/http-crawl-non_statics", "192.0.2.130", [71, 48], {
      country: "US",
      as: "AS64500 Example Cloud",
    }),
    decision(17, "CAPI", "crowdsecurity/ssh-bf", "203.0.113.0/24", [120, 9], {
      country: "NL",
      as: "AS64501 Example Colo",
    }),
    decision(18, "CAPI", "crowdsecurity/http-bad-user-agent", "2001:db8:bad::1", [44, 30], {
      country: "BR",
      as: "AS64502 Example Net",
    }),
  ] satisfies Decision[],
  alerts: [
    alert(1, "crowdsecurity/ssh-bf", "203.0.113.9", "RO", "AS64496 Example Hosting", 6, 18),
    alert(2, "crowdsecurity/ssh-slow-bf", "198.51.100.4", "DE", "AS64497 Example Transit", 10, 95),
    alert(3, "crowdsecurity/http-probing", "192.0.2.201", "FR", "AS64503 Example ISP", 11, 140),
    alert(4, "crowdsecurity/ssh-bf", "203.0.113.55", "CN", "AS64498 Example Telecom", 6, 60 * 7),
    alert(
      5,
      "crowdsecurity/http-sensitive-files",
      "198.51.100.31",
      "US",
      "AS64500 Example Cloud",
      5,
      60 * 15,
    ),
    alert(6, "crowdsecurity/ssh-bf", "192.0.2.19", "VN", "AS64504 Example Mobile", 8, 60 * 40),
  ],
  bouncers: [
    {
      name: "firewall-bouncer-nftables",
      ipAddress: "127.0.0.1",
      valid: true,
      lastPull: iso(1),
      type: "crowdsec-firewall-bouncer",
      version: "v0.0.31",
    },
    {
      name: "caddy-bouncer",
      ipAddress: "172.18.0.4",
      valid: true,
      lastPull: iso(2),
      type: "caddy-cs-bouncer",
      version: "v0.9.1",
    },
  ],
  /** The server's verdict: the firewall bouncer pulled a minute ago and its set drops. */
  enforcement: {
    state: "enforcing",
    summary:
      "firewall-bouncer-nftables pulled 1 min ago; the kernel holds 7 addresses in crowdsec-blacklists-crowdsec, crowdsec-blacklists-cscli and a hooked rule drops them.",
    bouncers: [
      {
        name: "caddy-bouncer",
        kind: "proxy",
        valid: true,
        lastPull: iso(2),
        pullAgeSeconds: 120,
        fresh: true,
      },
      {
        name: "firewall-bouncer-nftables",
        kind: "firewall",
        valid: true,
        lastPull: iso(1),
        pullAgeSeconds: 60,
        fresh: true,
        unit: "crowdsec-firewall-bouncer",
        unitActive: true,
      },
    ],
    kernel: {
      backend: "nftables",
      entries: 7,
      sets: [
        {
          family: "ip",
          table: "crowdsec",
          name: "crowdsec-blacklists-crowdsec",
          entries: 5,
          dropped: true,
          hooks: ["input"],
        },
        {
          family: "ip",
          table: "crowdsec",
          name: "crowdsec-blacklists-cscli",
          entries: 2,
          dropped: true,
          hooks: ["input"],
        },
      ],
    },
    checkedAt: iso(0),
    freshness: "3m0s",
    enforcedBy: ["firewall-bouncer-nftables", "caddy-bouncer"],
  },
}

/** The same host after the firewall bouncer's table was flushed by a ruleset reload. */
export const crowdsecFlushed = {
  ...crowdsec,
  enforcement: {
    ...crowdsec.enforcement,
    state: "degraded",
    summary:
      "firewall-bouncer-nftables is pulling decisions, but no CrowdSec set exists in the kernel, so nothing it pulled is dropped.",
    kernel: { entries: 0, sets: [] },
    enforcedBy: [],
    missing: [
      {
        bouncer: "firewall-bouncer-nftables",
        reason: "no CrowdSec set exists in nftables or ipset",
      },
    ],
  },
}

function alert(
  id: number,
  scenario: string,
  ip: string,
  country: string,
  asName: string,
  eventsCount: number,
  minutesAgo: number,
) {
  return {
    id,
    scenario,
    source: { ip, scope: "Ip", value: ip, country, asName },
    eventsCount,
    createdAt: iso(minutesAgo),
    decisions: 1,
  }
}

type SuricataAlert = {
  time: string
  srcIp: string
  srcPort?: number
  destIp: string
  destPort?: number
  proto?: string
  appProto?: string
  signature: string
  signatureId: number
  category?: string
  severity: number
  action?: "allowed" | "blocked"
}

const SIGNATURES = {
  mssql: ["ET SCAN Suspicious inbound to MSSQL port 1433", 2010935, "Potentially Bad Traffic", 2],
  ssh: ["ET SCAN Potential SSH Scan", 2001219, "Attempted Information Leak", 2],
  log4j: [
    "ET EXPLOIT Apache Log4j RCE Attempt (http ldap) (CVE-2021-44228)",
    2034647,
    "Attempted Administrator Privilege Gain",
    1,
  ],
  shell: [
    "ET WEB_SERVER Possible CVE-2014-6271 Attempt in HTTP Header",
    2019232,
    "Attempted Administrator Privilege Gain",
    1,
  ],
  nmap: ["ET SCAN NMAP -sS window 1024", 2009582, "Attempted Information Leak", 3],
  telnet: ["GPL TELNET Bad Login", 2101251, "Potentially Bad Traffic", 3],
  ua: ["ET USER_AGENTS Suspicious User-Agent (zgrab)", 2025379, "Misc activity", 3],
} as const

function hit(
  minutesAgo: number,
  key: keyof typeof SIGNATURES,
  src: [string, number],
  dest: [string, number],
  proto: string,
  appProto?: string,
  action: "allowed" | "blocked" = "allowed",
): SuricataAlert {
  const [signature, signatureId, category, severity] = SIGNATURES[key]
  return {
    time: iso(minutesAgo),
    srcIp: src[0],
    srcPort: src[1],
    destIp: dest[0],
    destPort: dest[1],
    proto,
    appProto,
    signature,
    signatureId,
    category,
    severity,
    action,
  }
}

const HOST = "198.51.100.10"

/**
 * One signature as the backend counts it: how often, from how many sources,
 * first and last seen. The backend always sends sources, and lastSeen whenever
 * an alert carried a time, which eve.json always gives.
 */
const topOf = (key: keyof typeof SIGNATURES, count: number, sources: number, minutes: number) => {
  const [signature, signatureId, category, severity] = SIGNATURES[key]
  return {
    signature,
    signatureId,
    category,
    severity,
    count,
    sources,
    firstSeen: iso(60 * 20),
    lastSeen: iso(minutes),
  }
}

/** Twenty alerts, newest first, across all three severities. */
export const suricata = {
  installed: true,
  active: true,
  version: "7.0.8",
  mode: "ids",
  modeSource: "/etc/default/suricata",
  alerts: [
    hit(2, "log4j", ["203.0.113.141", 51822], [HOST, 443], "TCP", "http"),
    hit(5, "mssql", ["192.0.2.201", 40112], [HOST, 1433], "TCP"),
    hit(9, "ssh", ["203.0.113.9", 36004], [HOST, 22], "TCP", "ssh"),
    hit(14, "nmap", ["198.51.100.31", 44721], [HOST, 80], "TCP"),
    hit(19, "ssh", ["203.0.113.9", 36118], [HOST, 22], "TCP", "ssh"),
    hit(26, "shell", ["192.0.2.19", 58210], [HOST, 8080], "TCP", "http"),
    hit(33, "telnet", ["198.51.100.200", 49310], [HOST, 23], "TCP"),
    hit(41, "mssql", ["192.0.2.201", 40890], [HOST, 1433], "TCP"),
    hit(47, "ua", ["203.0.113.55", 33310], [HOST, 443], "TCP", "http"),
    hit(58, "nmap", ["198.51.100.31", 44910], [HOST, 443], "TCP"),
    hit(72, "ssh", ["198.51.100.4", 52000], [HOST, 22], "TCP", "ssh"),
    hit(88, "log4j", ["203.0.113.141", 51990], [HOST, 443], "TCP", "http"),
    hit(97, "telnet", ["198.51.100.200", 49511], [HOST, 23], "TCP"),
    hit(120, "mssql", ["192.0.2.130", 40010], [HOST, 1433], "TCP"),
    hit(150, "ua", ["203.0.113.55", 33402], [HOST, 80], "TCP", "http"),
    hit(171, "nmap", ["198.51.100.31", 45002], [HOST, 22], "TCP"),
    hit(203, "ssh", ["203.0.113.9", 37200], [HOST, 22], "TCP", "ssh"),
    hit(260, "shell", ["192.0.2.19", 58400], [HOST, 8080], "TCP", "http"),
    hit(310, "mssql", ["192.0.2.130", 40222], [HOST, 1433], "UDP"),
    hit(402, "telnet", ["198.51.100.200", 49602], [HOST, 23], "TCP"),
  ] satisfies SuricataAlert[],
  scanned: 214,
  bySeverity: [
    { severity: 1, label: "High", count: 6 },
    { severity: 2, label: "Medium", count: 58 },
    { severity: 3, label: "Low", count: 150 },
  ],
  // Counted from the alerts above: sources are the distinct addresses, last
  // seen the newest hit of each.
  topSignatures: [
    topOf("mssql", 61, 2, 5),
    topOf("nmap", 47, 1, 14),
    topOf("telnet", 39, 1, 33),
    topOf("ssh", 33, 2, 9),
    topOf("ua", 24, 1, 47),
    topOf("log4j", 6, 1, 2),
  ],
  rulesLoaded: 47213,
  logPath: "/var/log/suricata/eve.json",
  capture: {
    at: iso(1),
    uptimeSeconds: 7200,
    kernelPackets: 1824113,
    kernelDrops: 12,
    decoderPackets: 1824101,
  },
  interfaces: { configured: ["eth0"], candidates: ["eth0", "ens4", "tailscale0"], editable: true },
  rules: {
    file: "/var/lib/suricata/rules/suricata.rules",
    updatedAt: iso(60 * 26),
    sources: ["et/open"],
    updater: true,
  },
  inline: {
    queues: [
      {
        source: "iptables-save",
        chain: "FORWARD",
        queue: "0",
        bypass: false,
        rule: "-A FORWARD -j NFQUEUE --queue-num 0",
      },
    ],
    failOpen: false,
    words:
      "A queue rule without bypass drops what it queues whenever Suricata is not reading — a stopped or restarting Suricata then cuts that traffic, the dashboard's included if it is queued.",
  },
}

/**
 * sshd as `sshd -T` reports it with the five forwarding directives. The four
 * the jump-host preset sets all differ from it, so staging the preset changes
 * four values; MaxSessions is not one of them.
 */
export const sshd = {
  available: true,
  source: "/usr/sbin/sshd -T",
  ports: ["22"],
  managedFile: "/etc/ssh/sshd_config.d/99-just-dashboard.conf",
  keyedAccounts: [{ user: "ubuntu", keys: 2 }],
  hasMatchBlocks: false,
  socket: { unit: "ssh.socket", ports: ["22"] },
  settings: [
    {
      key: "permitrootlogin",
      label: "Root login",
      value: "prohibit-password",
      recommended: "prohibit-password",
      secure: true,
      detail: "Whether root may log in over SSH at all.",
      options: ["no", "prohibit-password", "forced-commands-only", "yes"],
      kind: "choice",
    },
    {
      key: "passwordauthentication",
      label: "Password authentication",
      value: "yes",
      recommended: "no",
      secure: false,
      detail: "Whether a password alone is enough to get a shell.",
      risk: "With this on, your server's security is whatever the weakest password on it is.",
      options: ["no", "yes"],
      kind: "choice",
    },
    {
      key: "maxauthtries",
      label: "Attempts per connection",
      value: "6",
      recommended: "3 or fewer",
      secure: false,
      detail: "How many guesses one connection gets.",
      risk: "Six passwords per handshake instead of one.",
      kind: "number",
    },
    {
      key: "port",
      label: "Port",
      value: "22",
      recommended: "any",
      secure: true,
      detail: "Where sshd listens.",
      kind: "number",
    },
    {
      key: "allowtcpforwarding",
      label: "TCP forwarding",
      value: "no",
      recommended: "no",
      secure: true,
      detail:
        "Whether a login may ask this server to open connections for it. It is what lets ssh -J use this server as a jump host.",
      options: ["yes", "no", "local", "remote", "all"],
      kind: "choice",
    },
    {
      key: "allowagentforwarding",
      label: "Agent forwarding",
      value: "yes",
      recommended: "no",
      secure: false,
      detail: "Whether a login may forward its ssh-agent to this server.",
      risk: "Anybody who is root here while you are logged in can use your keys.",
      options: ["yes", "no"],
      kind: "choice",
    },
    {
      key: "gatewayports",
      label: "Gateway ports",
      value: "clientspecified",
      recommended: "no",
      secure: false,
      detail: "Whether a forwarded port listens on every interface rather than on loopback.",
      risk: "A reverse tunnel can publish a service on this server's public address.",
      options: ["no", "yes", "clientspecified"],
      kind: "choice",
    },
    {
      key: "permittunnel",
      label: "Tunnel devices",
      value: "ethernet",
      recommended: "no",
      secure: false,
      detail: "Whether a login may open a tun or tap device on this server.",
      risk: "A layer-2 tunnel is a way onto this server's network that no firewall rule names.",
      options: ["no", "yes", "point-to-point", "ethernet"],
      kind: "choice",
    },
    {
      key: "maxsessions",
      label: "Sessions per connection",
      value: "10",
      recommended: "any",
      secure: true,
      detail: "How many shells, forwards and subsystems one network connection may multiplex.",
      kind: "number",
    },
    {
      key: "allowusers",
      label: "Only these accounts may log in",
      value: "",
      recommended: "",
      secure: true,
      detail: "A space-separated list.",
      kind: "list",
    },
  ],
}

/** What `/network/vpn` gives the bastion's suggestions: two tunnel peers, three tailnet machines. */
export const vpn = {
  wireguard: {
    installed: true,
    interfaces: [
      {
        name: "wg0",
        subnet: "10.8.0.0/24",
        peers: [
          { name: "office-nas", publicKey: "k1", address: "10.8.0.2/32", online: true },
          { name: "phone", publicKey: "k2", address: "10.8.0.3/32", online: false },
          { name: "branch-office", publicKey: "k3", address: "192.168.50.0/24", online: true },
        ],
      },
    ],
  },
  tailscale: {
    installed: true,
    peers: [
      {
        id: "n1",
        hostName: "build-box",
        tailscaleIps: ["100.64.0.12", "fd7a:115c:a1e0::c"],
        online: true,
      },
      { id: "n2", hostName: "laptop", tailscaleIps: ["100.64.0.20"], online: false },
      { id: "n3", hostName: "db-replica", tailscaleIps: ["100.64.0.31"], online: true },
    ],
  },
  headscale: {},
}

export const overview = {
  dockerNetworks: [
    {
      id: "n-1",
      name: "app_default",
      subnets: ["172.18.0.0/16"],
      containers: [
        { name: "web", image: "caddy:2" },
        { name: "api", image: "app:latest" },
      ],
    },
    { id: "n-2", name: "monitoring", subnets: ["172.19.0.0/24"], containers: [] },
  ],
}

/**
 * The three engines folded by address, as `/security/blocks` answers for the
 * jails, decisions and firewall above: the sshd jail and CrowdSec both hold
 * 203.0.113.9, which also sits inside a /24 the firewall denies.
 */
export const blocks = {
  distinct: 9,
  duplicated: 2,
  covered: 2,
  communityOnly: 4,
  truncated: false,
  engines: [
    { engine: "fail2ban", read: true, count: 2 },
    { engine: "crowdsec", read: true, count: 7 },
    { engine: "firewall", read: true, count: 1 },
  ],
  entries: [
    {
      value: "203.0.113.9",
      range: false,
      engines: ["crowdsec", "fail2ban"],
      sources: [
        { engine: "fail2ban", ref: "sshd", since: iso(40), until: iso(40 - 120) },
        {
          engine: "crowdsec",
          ref: "11",
          detail: "crowdsecurity/ssh-bf",
          origin: "crowdsec",
          until: until(3, 12),
        },
      ],
      coveredBy: ["203.0.113.0/24"],
    },
    {
      value: "198.51.100.4",
      range: false,
      engines: ["crowdsec", "fail2ban"],
      sources: [
        { engine: "fail2ban", ref: "sshd" },
        {
          engine: "crowdsec",
          ref: "12",
          detail: "crowdsecurity/ssh-slow-bf",
          origin: "crowdsec",
          until: until(1, 40),
        },
      ],
    },
    {
      value: "192.0.2.77",
      range: false,
      engines: ["crowdsec"],
      sources: [{ engine: "crowdsec", ref: "13", detail: "manual", origin: "cscli" }],
    },
    {
      value: "203.0.113.0/24",
      range: true,
      engines: ["firewall"],
      sources: [{ engine: "firewall", ref: "1", detail: "deny" }],
    },
  ],
}

/** The sshd jail's policy on a host whose sshd moved to 2222 while the ban still names ssh. */
export const sshdPolicy = {
  name: "sshd",
  rule: "5 failures within 10 minutes earn a 2-hour ban",
  values: [
    { key: "bantime", running: "7200", dropIn: "7200" },
    { key: "findtime", running: "600" },
    { key: "maxretry", running: "5", dropIn: "3", drift: true },
  ],
  watches: { kind: "journal", match: "_SYSTEMD_UNIT=ssh.service + _COMM=sshd" },
  actions: [
    {
      name: "iptables-multiport",
      kind: "firewall",
      enforces: true,
      allPorts: false,
      ports: ["ssh"],
      words: "drops a banned address on ssh in the firewall",
    },
    {
      name: "sendmail-whois",
      kind: "report",
      enforces: false,
      allPorts: false,
      words: "reports the ban and blocks nothing",
    },
  ],
  coverage: { service: "sshd", listening: ["2222"], covered: [], uncovered: ["2222"] },
  ignoreSelf: true,
  ignoreIp: ["127.0.0.0/8", "::1"],
  findings: [
    {
      level: "warning",
      text: "maxretry is 5 in the running server and 3 in the drop-in, so a restart changes it.",
    },
    {
      level: "critical",
      text: "sshd listens on 2222, and the ban drops only ssh: a banned address keeps reaching sshd.",
    },
  ],
}

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(fresh(body)),
  })
}

/**
 * Intrusion's and SSH's API, answered from the fixtures above; every write is
 * recorded. `overrides` answers a GET route with a body of its own (a
 * tool that is not installed, a log Suricata may not read) and `refuse`
 * answers a write — keyed `"POST /path"` — with an error, which is how a
 * ban that would lock the operator out is drawn.
 */
export async function mockIntrusion(
  page: Page,
  mutations: Mutation[] = [],
  options: {
    session?: typeof admin
    overrides?: Record<string, unknown>
    /** GET routes the account may not read, answered 403 as the server does. */
    forbidden?: string[]
    refuse?: Record<string, { status: number; code: string; message: string }>
  } = {},
) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, "")
    if (request.method() !== "GET") {
      mutations.push({ method: request.method(), path, body: request.postDataJSON() })
      const refusal = options.refuse?.[`${request.method()} ${path}`]
      if (refusal) {
        return json(
          route,
          { error: { code: refusal.code, message: refusal.message } },
          refusal.status,
        )
      }
      if (/^\/fail2ban\/[^/]+\/journal$/.test(path))
        return json(route, {
          file: "/etc/fail2ban/jail.d/99-just-dashboard.local",
          restarted: true,
        })
      return json(route, { output: "ok" })
    }
    if (options.forbidden?.includes(path)) {
      return json(route, { error: { code: "forbidden", message: "Not allowed." } }, 403)
    }
    const overrides = options.overrides ?? {}
    if (path in overrides) return json(route, overrides[path])
    switch (path) {
      case "/auth/session":
        return json(route, options.session ?? admin)
      case "/exposure":
        return json(route, exposure)
      case "/security/posture":
        return json(route, posture)
      case "/firewall/":
        return json(route, firewall)
      case "/firewall/history":
        return json(route, { events: [], limits: [] })
      case "/firewall/access":
        return json(route, { backend: "ufw", checks: [] })
      case "/firewall/preflight":
        return json(route, { backend: "ufw", findings: [], checks: [] })
      case "/fail2ban/":
        return json(route, jails)
      case "/fail2ban/offenders":
        return json(route, offenders)
      case "/fail2ban/sshd/policy":
        return json(route, sshdPolicy)
      case "/fail2ban/sshd/bans":
        return json(route, sshdBans)
      case "/security/blocks":
        return json(route, blocks)
      case "/security/boundary/check":
        return json(route, { impacts: [] })
      case "/network/changes/current":
        return json(route, { available: false, owned: false, change: null })
      case "/security/crowdsec/":
        return json(route, crowdsec)
      case "/security/suricata/":
        return json(route, suricata)
      case "/ssh/config":
        return json(route, sshd)
      case "/network/vpn":
        return json(route, vpn)
      case "/network/overview":
        return json(route, overview)
      case "/updates/self":
        return json(route, { current: "0.7.1", latest: "0.7.1" })
      default:
        return json(route, [])
    }
  })
  return mockHostLogs(page)
}

/*
 * The engines' reading views (security-engines.spec.ts): the fields the
 * CrowdSec and Suricata views draw beyond what the page's shell reads.
 */

/** cscli without `--all` lists this server's own decisions: twelve, one of them by hand. */
const ownDecisions = [
  ...crowdsec.decisions.filter((d) => d.origin !== "CAPI"),
  ...[
    ["crowdsecurity/http-probing", "192.0.2.31"],
    ["crowdsecurity/http-bad-user-agent", "192.0.2.32"],
    ["crowdsecurity/ssh-bf", "198.51.100.41"],
    ["crowdsecurity/ssh-bf", "198.51.100.42"],
    ["crowdsecurity/http-crawl-non_statics", "203.0.113.61"],
    ["crowdsecurity/http-sensitive-files", "203.0.113.62"],
    ["crowdsecurity/ssh-slow-bf", "2001:db8:51::7"],
    ["crowdsecurity/http-probing", "203.0.113.63"],
    ["crowdsecurity/ssh-bf", "198.51.100.43"],
  ].map(([scenario, value], i) =>
    decision(30 + i, "crowdsec", scenario, value, [2 + i, 10], { country: "FR" }),
  ),
] satisfies Decision[]

/** A CrowdSec that enforces and reads its logs: the engine's line, its tables, no findings. */
export const crowdsecEngine = {
  ...crowdsec,
  decisions: ownDecisions,
  version: "1.6.4",
  activeSince: iso(60 * 24 * 3),
  lapi: { url: "http://127.0.0.1:8080/", reachable: true },
  console: { registered: true, enrolledKnown: false, enrolled: false },
  counts: {
    local: 11,
    manual: 1,
    community: 15002,
    lists: 900,
    other: 0,
    listNames: ["firehol_l1"],
  },
  alerts: [
    ...crowdsec.alerts,
    {
      ...alert(7, "manual 'ban' from 'operator'", "192.0.2.77", "", "", 1, 60 * 2),
      manual: true,
    },
  ],
  bouncers: [
    ...crowdsec.bouncers.map((b) => ({ ...b, revoked: false })),
    {
      name: "old-nginx-bouncer",
      ipAddress: "127.0.0.1",
      valid: false,
      revoked: true,
      type: "crowdsec-nginx-bouncer",
      version: "v1.0.8",
    },
  ],
  acquisition: [
    {
      source: "file",
      target: "/var/log/auth.log",
      type: "syslog",
      file: "/etc/crowdsec/acquis.yaml",
      exists: true,
      read: true,
      lines: 18234,
      parsed: 18100,
      unparsed: 134,
    },
    {
      source: "file",
      target: "/var/log/caddy/access.log",
      type: "caddy",
      file: "/etc/crowdsec/acquis.d/caddy.yaml",
      exists: true,
      read: true,
      lines: 92011,
      parsed: 92011,
      unparsed: 0,
    },
    {
      source: "journalctl",
      target: "_SYSTEMD_UNIT=ssh.service",
      type: "syslog",
      file: "/etc/crowdsec/acquis.d/ssh.yaml",
      read: false,
      lines: 0,
      parsed: 0,
      unparsed: 0,
    },
  ],
  logGaps: [],
  hub: {
    collections: ["crowdsecurity/linux", "crowdsecurity/sshd", "crowdsecurity/caddy"],
    scenarios: 14,
    parsers: 9,
    attention: [] as { kind: string; name: string; version?: string; status: string }[],
  },
}

/** The same engine with everything a reader can fix wrong at once. */
export const crowdsecTrouble = {
  ...crowdsecEngine,
  yours: [11],
  lapi: {
    url: "http://127.0.0.1:8080/",
    reachable: false,
    error: "dial tcp 127.0.0.1:8080: connect: connection refused",
  },
  enforcement: {
    ...crowdsec.enforcement,
    state: "stale",
    summary: "firewall-bouncer-nftables last pulled 3 h ago; nothing pulled since is dropped.",
    enforcedBy: [],
  },
  firewallMode: {
    config: "/etc/crowdsec/bouncers/crowdsec-firewall-bouncer.yaml",
    mode: "nftables",
    missing: "nft",
  },
  logGaps: [
    {
      service: "nginx",
      log: "/var/log/nginx/access.log",
      collection: "crowdsecurity/nginx",
      problem: "unread",
    },
    {
      service: "caddy",
      log: "/var/log/caddy/access.log",
      collection: "crowdsecurity/caddy",
      problem: "unparsed",
    },
  ],
  hub: {
    ...crowdsecEngine.hub,
    attention: [
      { kind: "parsers", name: "crowdsecurity/sshd-logs", version: "2.8", status: "outdated" },
      { kind: "scenarios", name: "crowdsecurity/ssh-bf", version: "0.3", status: "outdated" },
      { kind: "parsers", name: "crowdsecurity/caddy-logs", status: "tainted" },
    ],
  },
}

/** More decisions than one read returns: the list says it stops. */
export const crowdsecCapped = {
  ...crowdsecEngine,
  decisionsCapped: true,
  decisions: Array.from({ length: 60 }, (_, i) =>
    decision(100 + i, "crowdsec", "crowdsecurity/ssh-bf", `198.51.100.${100 + i}`, [1 + i, 0]),
  ),
}

/** CrowdSec missing on a distribution whose repositories do not carry it. */
export const crowdsecMissing = {
  installed: false,
  active: false,
  decisions: [],
  alerts: [],
  bouncers: [],
  install: {
    distro: "Rocky Linux 9",
    package: "crowdsec",
    inRepos: false,
    words: "neither the base repositories nor EPEL carry CrowdSec; its own repository does.",
    commands: ["curl -s https://install.crowdsec.net | sudo sh", "sudo dnf install crowdsec"],
  },
}

/** A Suricata on a recent rule set, its log rotated, every signature in the part read. */
export const suricataEngine = {
  ...suricata,
  version: "7.0.10",
  activeSince: iso(60 * 5),
  signatures: [
    topOf("mssql", 61, 3, 5),
    topOf("nmap", 47, 1, 14),
    topOf("telnet", 39, 1, 33),
    topOf("ssh", 33, 2, 9),
    topOf("ua", 24, 1, 47),
    topOf("shell", 4, 1, 26),
    topOf("log4j", 6, 1, 2),
  ],
  interfaces: {
    ...suricata.interfaces,
    source: "suricata.yaml",
    host: [
      {
        name: "eth0",
        up: true,
        addresses: ["198.51.100.10"],
        defaultRoute: true,
        kind: "physical",
      },
      { name: "ens4", up: true, addresses: ["192.0.2.10"], kind: "physical" },
      { name: "tailscale0", up: true, addresses: ["100.100.1.10"], kind: "tunnel" },
      { name: "docker0", up: false, addresses: [], kind: "bridge" },
    ],
    missing: [] as string[],
    down: [] as string[],
  },
  rules: {
    ...suricata.rules,
    dir: "/var/lib/suricata/rules",
    files: [{ path: "/var/lib/suricata/rules/suricata.rules", exists: true, rules: 47213 }],
  },
  log: {
    path: "/var/log/suricata/eve.json",
    size: 48_000_000,
    partial: true,
    rotated: false,
    logrotate: true,
  },
}

/**
 * Set up on Rocky Linux: the interface written in /etc/sysconfig/suricata,
 * one that does not exist, no rules fetched yet, and the service stopped.
 */
export const suricataSettingUp = {
  ...suricataEngine,
  active: false,
  activeSince: undefined,
  rulesLoaded: 0,
  alerts: [],
  scanned: 0,
  bySeverity: [],
  topSignatures: [],
  signatures: [],
  capture: undefined,
  interfaces: {
    ...suricataEngine.interfaces,
    configured: ["eth1"],
    source: "OPTIONS in /etc/sysconfig/suricata",
    missing: ["eth1"],
  },
  rules: {
    ...suricataEngine.rules,
    updatedAt: undefined,
    sources: [],
    files: [{ path: "/var/lib/suricata/rules/suricata.rules", exists: false, rules: 0 }],
  },
  log: undefined,
}

/** Rules not updated for twelve days. */
export const suricataStale = {
  ...suricataEngine,
  rules: { ...suricataEngine.rules, updatedAt: iso(60 * 24 * 12) },
}

/** Inline through NFQUEUE, the first alert dropped. */
export const suricataIps = {
  ...suricataEngine,
  mode: "ips",
  inlineVia: "nfqueue",
  modeSource: "OPTIONS in /etc/sysconfig/suricata (-q 0)",
  alerts: suricata.alerts.map((a, i) => (i === 0 ? { ...a, action: "blocked" } : a)),
}

/** Suricata missing on a distribution whose repositories carry it. */
export const suricataMissing = {
  installed: false,
  active: false,
  mode: "ids",
  alerts: [],
  scanned: 0,
  bySeverity: [],
  topSignatures: [],
  logPath: "/var/log/suricata/eve.json",
  interfaces: { configured: [], candidates: [], editable: false },
  rules: { file: "", sources: [], updater: false },
  inline: { queues: [], failOpen: true, words: "" },
  install: {
    distro: "Debian 12",
    package: "suricata",
    inRepos: false,
    words: "Suricata is in bookworm-backports, not in the main archive.",
    commands: [
      "echo 'deb http://deb.debian.org/debian bookworm-backports main' | sudo tee /etc/apt/sources.list.d/backports.list",
      "sudo apt update && sudo apt install -t bookworm-backports suricata",
    ],
  },
}

/** GET /security/suricata/rules/2034647 */
export const suricataRule = {
  signatureId: 2034647,
  rev: 3,
  message: "ET EXPLOIT Apache Log4j RCE Attempt (http ldap) (CVE-2021-44228)",
  classtype: "attempted-admin",
  action: "alert",
  enabled: true,
  text: 'alert http any any -> $HOME_NET any (msg:"ET EXPLOIT Apache Log4j RCE Attempt (http ldap) (CVE-2021-44228)"; content:"${jndi:ldap"; classtype:attempted-admin; reference:cve,2021-44228; sid:2034647; rev:3;)',
  file: "/var/lib/suricata/rules/suricata.rules",
  line: 31877,
  references: [
    { kind: "cve", value: "2021-44228", url: "https://nvd.nist.gov/vuln/detail/CVE-2021-44228" },
  ],
}
