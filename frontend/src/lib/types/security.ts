/*
 * Security: the firewall's service presets and app profiles, fail2ban jails
 * and blocks, the access boundary, logins and attackers, how the dashboard
 * is exposed, sshd, CrowdSec and Suricata.
 */

/** A named port from the server's catalogue, with its warning attached. */
export type ServicePreset = {
  key: string
  name: string
  port: string
  protocol: string
  detail: string
  danger?: string
}

/** A ufw application profile, as the host's own packages define it. */
export type AppProfile = {
  name: string
  title?: string
  description?: string
  ports: string[]
}

export type Fail2banJail = {
  name: string
  currentlyFailed: number
  totalFailed: number
  currentlyBanned: number
  totalBanned: number
  bannedIps: string[]
  fileList: string[]
  /** What a jail on `backend = systemd` reads instead of a file. */
  journalMatch?: string
  /** Watched files this host does not have. */
  missing?: string[]
  /** A journal jail on sshd that matches neither sshd-session nor its unit. */
  missesSessions?: boolean
  /** `bannedIps` stops short of `currentlyBanned`. */
  bannedCapped?: boolean
  /** The policy in force, in seconds and a count, where it was read. */
  banTime?: number
  findTime?: number
  maxRetry?: number
  /** fail2ban listed the jail and would not report on it. */
  error?: string
}

/** Why an installed fail2ban is not answering. */
export type Fail2banFault = {
  /** systemd's ActiveState for fail2ban.service, where it was asked. */
  unit?: string
  reason?: "missing-log" | "config" | "socket" | "permission"
  jail?: string
  /** The line that says so, from the unit's journal or the client. */
  said?: string
  /** The jail's filter can read the journal: POST /fail2ban/{jail}/journal. */
  journal?: boolean
}

/** How fail2ban comes onto this host. */
export type Fail2banInstall = {
  family?: "debian" | "rhel" | "fedora" | "suse" | "arch"
  packages: string[]
  command: string
  /** fail2ban is EPEL's here and EPEL is not set up yet. */
  epel?: boolean
}

/** What pointing a jail at the journal did. */
export type JailJournalResult = {
  file: string
  restarted?: boolean
  reloaded?: boolean
  warning?: string
}

/** One ban a jail holds now. A permanent ban has no `until`. */
export type JailBan = {
  ip: string
  since?: string
  until?: string
  permanent?: boolean
}

export type JailBans = {
  jail: string
  bans: JailBan[]
  capped?: boolean
}

/** A jail's working policy: this many failures in this window earns this ban. */
/** What happened to a jail parameter change, in both halves. */
export type JailParamResult = {
  applied: boolean
  persisted: boolean
  file?: string
  output?: string
  warning?: string
}

export type JailConfig = {
  name: string
  banTime: number
  findTime: number
  maxRetry: number
  ignoreIp: string[]
  actions: string[]
  error?: string
}

/** What a jail's numbers and actions mean together, read from the running server. */
export type JailPolicy = {
  name: string
  rule: string
  values: { key: string; running: string; dropIn?: string; drift?: boolean }[]
  watches: { kind: "files" | "journal" | "none"; files?: string[]; match?: string }
  actions: {
    name: string
    kind: "firewall" | "route" | "edge" | "report" | "unknown"
    enforces: boolean
    allPorts: boolean
    ports?: string[]
    words: string
  }[]
  coverage?: { service: string; listening: string[]; covered: string[]; uncovered: string[] }
  ignoreSelf: boolean
  ignoreIp: string[]
  findings: { level: "critical" | "warning" | "notice"; text: string }[]
  error?: string
}

export type BoundaryState = "held" | "broken" | "unknown"

export type BoundaryCheck = {
  id: "ingress" | "allowlist" | "tailnet" | "ssh" | "previews"
  state: BoundaryState
  title: string
  detail: string
  facts?: string[]
}

/** How the dashboard and its previews are reached, read as they are. */
export type AccessBoundary = {
  checks: BoundaryCheck[]
  checkedAt: string
  allowlist: string[]
  client?: string
  operator?: string
  caddyPort: number
  sshPorts: string[]
  tailnetIp?: string
  previewMin: number
  previewMax: number
}

export type BoundaryProposal = {
  kind: "ban" | "firewall.rule" | "firewall.policy" | "ssh"
  target?: string
  action?: string
  port?: string
  protocol?: string
  policy?: string
  settings?: Record<string, string>
}

/** A cut ends this session's way in and is refused; an effect needs acknowledgement. */
export type BoundaryImpact = {
  boundary: BoundaryCheck["id"]
  level: "cuts" | "affects"
  text: string
}

export type BoundaryChange = {
  id: BoundaryCheck["id"]
  title: string
  before: BoundaryState
  after: BoundaryState
  detail: string
  lost: boolean
}

/** What a reconnection verification says about the boundary after a pending apply. */
export type BoundaryAfterVerify = {
  before: boolean
  checks: BoundaryCheck[]
  changes: BoundaryChange[]
  lost: number
}

export type BlockEngine = "fail2ban" | "crowdsec" | "firewall"

export type BlockedEntry = {
  value: string
  range: boolean
  sources: {
    engine: BlockEngine
    ref: string
    detail?: string
    origin?: string
    /** When a fail2ban ban began. */
    since?: string
    until?: string
    /** A fail2ban ban that never ends. */
    permanent?: boolean
    community?: boolean
  }[]
  engines: BlockEngine[]
  coveredBy?: string[]
}

/** fail2ban's bans, CrowdSec's decisions and the firewall's denies, folded by address. */
export type BlocksView = {
  entries: BlockedEntry[]
  distinct: number
  duplicated: number
  covered: number
  communityOnly: number
  truncated: boolean
  engines: { engine: BlockEngine; read: boolean; count: number; note?: string }[]
}

export type Offender = {
  ip: string
  bans: number
  jails: string[]
  first: string
  last: string
}

export type BanSummary = {
  total: number
  bans: number
  unbans: number
  offenders: Offender[]
  byJail: Record<string, number>
  perDay: { day: string; count: number }[]
  since?: string
  /** Where the record was read: the log's path, "journal", or none kept. */
  source?: string
}

export type LoginSession = {
  user: string
  tty: string
  from: string
  loginTime?: string
  idle?: string
  pid?: number
  command?: string
  isSsh: boolean
  /** How long the terminal has had no input, when it can be read. */
  idleSeconds?: number
  /** logind's session id, by which the session is ended whole. */
  id?: string
  /** "ssh", "console", "dashboard" (one of this dashboard's terminals) or "local". */
  how?: "ssh" | "console" | "dashboard" | "local"
  /** The terminal's foreground command, as `w` shows it. */
  running?: string
  /**
   * The session comes from the address this browser does. Only the address
   * is known, so two people behind one NAT both match: the page says "your
   * address", never "you".
   */
  you?: boolean
  /** The dashboard terminal's id, for a session that is one. */
  terminal?: string
}

/** How the dashboard itself can be reached, graded weakest-entry-first. */
/**
 * One entry from the host's own login accounting (wtmp, or btmp for failures).
 * Nothing here is recorded by the dashboard — it is the host's record, which
 * the Security page previously never showed.
 */
export type LoginRecord = {
  kind: "login" | "boot" | "shutdown"
  user: string
  tty: string
  from: string
  loginTime?: string
  endTime?: string
  /** How it ended when there is no end time: "down" or "crash". */
  ended?: string
  duration?: string
  active: boolean
  /** How sshd let the account in: publickey, password, keyboard-interactive/pam. */
  method?: string
  /** The accepted key's type and fingerprint. */
  key?: string
  /** Refused attempts from the same address in the day before this login. */
  failedBefore?: number
  /** The account has no earlier login in a record reaching two weeks further back. */
  first?: boolean
}

/** The login record with where it was read from and whether there is more of it. */
export type LoginHistory = {
  records: LoginRecord[]
  /** wtmp, wtmpdb, journal, auth.log or secure. */
  source: string
  /** Where the record starts, when the source says. */
  begins?: string
  /** The record holds older entries than were returned. */
  more: boolean
  /** The source the sign-in methods were joined from, when any were. */
  methodsFrom?: string
  methodsSince?: string
}

export type Exposure = {
  grade: "tailscale" | "tunnel" | "private" | "public" | "open"
  summary: string
  allowlist: string[]
  interfaces: string[]
  tailscaleIp?: string
  /** The address this browser is reaching the dashboard from — the one every lockout guard protects. */
  client?: string
}

/** One address folded across the failed-login record: who is trying, and how hard. */
export type Attacker = {
  address: string
  attempts: number
  /** The account names tried from this address, most tried first. */
  users: string[]
  /** How many distinct names it tried, of which `users` is the head. */
  accounts?: number
  first: string
  last: string
}

/** One account name folded across the failed-login record. */
export type TriedAccount = {
  user: string
  attempts: number
  addresses: number
  /** sshd said there is no such account. */
  invalid?: boolean
  last?: string
  /** This host has an account by this name. */
  exists?: boolean
  /** The account exists and its shell (nologin, false) refuses a login. */
  noLogin?: boolean
}

/** A login from an address that had been refused before it in the window. */
export type Breach = {
  address: string
  user: string
  method?: string
  at: string
  failures: number
}

export type AttackSummary = {
  attempts: number
  addresses: number
  windowHours: number
  /** The sample ran out inside the window, so every figure is a floor. */
  capped: boolean
  attackers: Attacker[]
  since?: string
  /** journal, auth.log, secure or btmp. */
  source?: string
  /** Where the source starts when that is inside the window. */
  begins?: string
  accounts?: TriedAccount[]
  breaches?: Breach[]
}

export type SSHSetting = {
  key: string
  label: string
  value: string
  detail: string
  risk?: string
  options?: string[]
  /**
   * "list" is a space-separated set of account names; empty means unrestricted.
   * "ports" is one or more ports, "methods" AuthenticationMethods' lists and
   * "startups" MaxStartups' start:rate:full.
   */
  kind: "choice" | "number" | "list" | "ports" | "methods" | "startups"
  /** The settings section: Authentication, Access, Sessions or Forwarding. */
  group?: string
  /** sshd's own value when nothing sets it. */
  default?: string
  /** The file and line that set the value sshd uses; absent for sshd's default. */
  origin?: string
  originLine?: number
}

/** One public key in an authorized_keys file: never the key itself, only what names it. */
export type AuthorizedKey = {
  type: string
  bits?: number
  /** SHA256:…, as `ssh-keygen -l` prints it. */
  fingerprint: string
  comment?: string
  options?: string[]
  file: string
  line: number
}

export type KeyedAccount = {
  user: string
  keys: number
  /** The account's shell refuses a login, so its keys open nothing. */
  noShell?: boolean
  entries?: AuthorizedKey[]
  groups?: string[]
}

/** Where sshd looks for keys, and what the files cannot say. */
export type SSHKeySources = {
  /** AuthorizedKeysFile's patterns, as sshd reads them (%h, %u…). */
  files: string[]
  /** AuthorizedKeysCommand, when one is set. */
  command?: string
  /** The command hands out keys the files do not hold, so the list may be short. */
  partial?: boolean
  /** Home directories that could not be read. */
  unreadable?: number
}

/** A Match block: values under it apply to the logins it names, not to everyone. */
export type SSHMatch = {
  criteria: string
  file: string
  line: number
  /** The dashboard's own block, written for a backup partner. */
  own?: boolean
  /** The keywords the block sets, lowercase: it keeps its own value for these. */
  keys?: string[]
}

export type SSHFacts = {
  usePam?: string
  listenAddresses?: string[]
}

/** The unit that runs sshd. */
export type SSHService = {
  unit: string
  active: string
  enabled?: string
  /** Connections are answered now: the service runs, or a socket holds the port. */
  running: boolean
}

/** One of the server's own keys, as a client is asked to trust it. */
export type SSHHostKey = {
  type: string
  bits?: number
  fingerprint: string
  file: string
}

/** The package that brings sshd on this distribution. */
export type SSHInstall = {
  distribution?: string
  package: string
  command: string
}

/**
 * A systemd socket unit standing in front of sshd.
 *
 * Where one is active it owns the listener and sshd_config's Port is read and
 * ignored — the default on Ubuntu since 22.10. The page has to say so, because
 * otherwise the port control is the one setting that reports success and
 * changes nothing.
 */
export type SSHSocket = {
  unit?: string
  ports?: string[]
  /** ListenStream's addresses, when the socket names any. */
  listen?: string[]
  dropIn?: string
  /** Ubuntu's generator writes the socket's port from sshd_config. */
  generated?: boolean
}

export type SSHDConfig = {
  available: boolean
  source: string
  settings: SSHSetting[]
  ports: string[]
  managedFile?: string
  /** 0.9.2's drop-in, still there: the next save moves its lines into managedFile. */
  legacyFile?: string
  keyedAccounts: KeyedAccount[]
  hasMatchBlocks: boolean
  socket?: SSHSocket
  error?: string
  /** The main file sshd reads: /etc/ssh/sshd_config, or openSUSE's /usr/etc one. */
  configFile?: string
  keySources?: SSHKeySources
  matchBlocks?: SSHMatch[]
  facts?: SSHFacts
  service?: SSHService
  version?: string
  hostKeys?: SSHHostKey[]
  /** sshd's own words when it refuses the configuration. */
  invalid?: string
  /** How to install sshd here, when there is none. */
  install?: SSHInstall
}

export type CrowdSecView = {
  installed: boolean
  active: boolean
  decisions: {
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
    /** Recorded and sent to no bouncer: its scenario runs in simulation. */
    simulated?: boolean
  }[]
  alerts: {
    id: number
    scenario: string
    source: { ip?: string; scope?: string; value?: string; country?: string; asName?: string }
    eventsCount: number
    createdAt: string
    decisions: number
    /** An alert cscli made for a ban by hand, not a detection. */
    manual?: boolean
    type?: string
  }[]
  bouncers: {
    name: string
    ipAddress?: string
    valid: boolean
    lastPull?: string
    type?: string
    version?: string
    revoked?: boolean
  }[]
  /** Whether a bouncer verifiably turns decisions into dropped traffic. */
  enforcement?: CrowdSecEnforcement
  error?: string
  version?: string
  activeSince?: string
  /** The list stopped at the read's cap; more of the engine's own are in force. */
  decisionsCapped?: boolean
  /** Every decision in force by origin, the community's included. */
  counts?: CrowdSecCounts
  lapi?: { url?: string; reachable: boolean; error?: string }
  console?: { registered: boolean; enrolledKnown: boolean; enrolled: boolean }
  acquisition?: CrowdSecAcquisition[]
  logGaps?: CrowdSecLogGap[]
  hub?: {
    collections: string[]
    scenarios: number
    parsers: number
    attention: { kind: string; name: string; version?: string; status: "outdated" | "tainted" }[]
  }
  firewallMode?: { config: string; mode: string; missing?: string }
  install?: EngineInstallHint
  /** Decisions covering the address this request came from. */
  yours?: number[]
  /** A running crowdsecurity/crowdsec container, where cscli is not on the host. */
  container?: string
}

export type CrowdSecCounts = {
  local: number
  manual: number
  community: number
  lists: number
  other: number
  listNames: string[]
}

export type CrowdSecAcquisition = {
  source: string
  target: string
  type?: string
  file: string
  exists?: boolean
  read: boolean
  lines: number
  parsed: number
  unparsed: number
}

export type CrowdSecLogGap = {
  service: string
  log: string
  collection: string
  problem: "unread" | "unparsed"
}

/** How a missing engine gets onto this server's distribution. */
export type EngineInstallHint = {
  distro?: string
  package: string
  inRepos: boolean
  words: string
  commands?: string[]
}

export type CrowdSecEnforcementState =
  "stopped" | "unenforced" | "stale" | "degraded" | "unverified" | "partial" | "enforcing"

export type CrowdSecEnforcement = {
  state: CrowdSecEnforcementState
  summary: string
  bouncers: {
    name: string
    kind: "firewall" | "proxy" | "other"
    valid: boolean
    lastPull?: string
    /** Seconds since the last pull; -1 for never. */
    pullAgeSeconds: number
    fresh: boolean
    unit?: string
    unitActive?: boolean
  }[]
  kernel?: {
    backend?: "nftables" | "ipset"
    sets: {
      family?: string
      table?: string
      name: string
      entries: number
      dropped: boolean
      hooks?: string[]
    }[]
    entries: number
    error?: string
  }
  checkedAt: string
  /** How recent a pull must be, in Go's duration spelling ("3m0s"). */
  freshness: string
  enforcedBy: string[]
  missing?: { bouncer?: string; reason: string }[]
}

export type SuricataView = {
  installed: boolean
  active: boolean
  version?: string
  mode: "ids" | "ips"
  modeSource?: string
  /**
   * An environment file the unit names that systemd refuses whole (a line is
   * not valid UTF-8); `stops` is the unit naming it without "-", so it does
   * not start.
   */
  refused?: { path: string; stops: boolean }
  alerts: {
    time: string
    srcIp: string
    srcPort?: number
    destIp: string
    destPort?: number
    proto?: string
    appProto?: string
    signature: string
    signatureId: number
    rev?: number
    category?: string
    severity: number
    action?: "allowed" | "blocked"
  }[]
  scanned: number
  bySeverity: { severity: number; label: string; count: number }[]
  topSignatures: SuricataSignature[]
  /** Every distinct signature in the part of the log read, most frequent first. */
  signatures?: SuricataSignature[]
  activeSince?: string
  inlineVia?: "nfqueue" | "af-packet"
  log?: {
    path: string
    size: number
    modTime?: string
    from?: string
    to?: string
    partial: boolean
    rotated: boolean
    logrotate: boolean
  }
  layout?: string
  install?: EngineInstallHint
  rulesLoaded?: number
  logPath: string
  logRefused?: string
  logError?: string
  /** The newest stats event in eve.json: whether the capture sees packets. */
  capture?: {
    at: string
    uptimeSeconds: number
    kernelPackets: number
    kernelDrops: number
    decoderPackets: number
  }
  interfaces: {
    configured: string[]
    candidates: string[]
    editable: boolean
    reason?: string
    /** Where the interface is written: suricata.yaml, or OPTIONS in /etc/sysconfig/suricata. */
    source?: string
    host?: SuricataHostInterface[]
    missing?: string[]
    down?: string[]
  }
  rules: {
    file: string
    updatedAt?: string
    sources: string[]
    updater: boolean
    dir?: string
    files?: { path: string; exists: boolean; rules: number }[]
    /** suricata-update's output that suricata.yaml does not load. */
    unloaded?: string
  }
  /** Read only: the queue rules an inline deployment depends on. */
  inline: {
    queues: {
      source: string
      chain: string
      queue: string
      bypass: boolean
      rule: string
    }[]
    failOpen: boolean
    words: string
    error?: string
  }
}

export type SuricataSignature = {
  signature: string
  signatureId: number
  category?: string
  severity: number
  count: number
  sources?: number
  blocked?: number
  firstSeen?: string
  lastSeen?: string
}

export type SuricataHostInterface = {
  name: string
  up: boolean
  addresses: string[]
  defaultRoute?: boolean
  kind: string
}

/** One rule as its file has it: GET /security/suricata/rules/{sid}. */
export type SuricataRule = {
  signatureId: number
  rev?: number
  message?: string
  classtype?: string
  action: string
  enabled: boolean
  text: string
  file: string
  line: number
  references: { kind: string; value: string; url?: string }[]
}
