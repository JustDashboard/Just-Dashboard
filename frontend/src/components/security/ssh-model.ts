import type { DotTone } from "@/components/tone"
import type { JobStatus, SSHDConfig, SSHSetting } from "@/lib/types"
import { plural } from "@/lib/format"

/**
 * What the SSH page reads out of sshd's configuration, as data: the ways a
 * login gets in, what is wrong with them, and which values are risky. Kept
 * apart from the components so each rule is tested on its own.
 *
 * A directive the server does not send is sshd's own default, which is what
 * sshd does with a directive nothing sets.
 */

/** A directive's value as the page holds it: the draft over the saved one. */
export type Read = (key: string) => string | undefined

/** The settings sections, in the page's order. */
export const SSH_GROUPS = ["Authentication", "Access", "Sessions", "Forwarding"] as const

/** The section of a directive an older server sent without one. */
const FALLBACK_GROUP: Record<string, (typeof SSH_GROUPS)[number]> = {
  passwordauthentication: "Authentication",
  kbdinteractiveauthentication: "Authentication",
  challengeresponseauthentication: "Authentication",
  pubkeyauthentication: "Authentication",
  permitrootlogin: "Authentication",
  permitemptypasswords: "Authentication",
  authenticationmethods: "Authentication",
  maxauthtries: "Authentication",
  port: "Access",
  allowusers: "Access",
  allowgroups: "Access",
  denyusers: "Access",
  denygroups: "Access",
  logingracetime: "Sessions",
  maxstartups: "Sessions",
  clientaliveinterval: "Sessions",
  clientalivecountmax: "Sessions",
  maxsessions: "Forwarding",
  allowtcpforwarding: "Forwarding",
  gatewayports: "Forwarding",
  allowagentforwarding: "Forwarding",
  permittunnel: "Forwarding",
  x11forwarding: "Forwarding",
}

export function settingGroup(setting: SSHSetting): string {
  const named = SSH_GROUPS.find((group) => group === setting.group)
  return named ?? FALLBACK_GROUP[setting.key.toLowerCase()] ?? "Sessions"
}

/** The defaults sshd runs with when nothing sets a directive. */
const DEFAULTS: Record<string, string> = {
  passwordauthentication: "yes",
  kbdinteractiveauthentication: "yes",
  pubkeyauthentication: "yes",
  permitrootlogin: "prohibit-password",
  permitemptypasswords: "no",
  allowtcpforwarding: "yes",
  gatewayports: "no",
  allowagentforwarding: "yes",
  permittunnel: "no",
  x11forwarding: "no",
}

/** Reads the saved configuration, sshd's default for what it does not send. */
export function savedValues(config: SSHDConfig): Read {
  return (key) => config.settings.find((s) => s.key === key)?.value ?? DEFAULTS[key]
}

/** With the draft over it. */
export function draftValues(config: SSHDConfig, pending: Record<string, string>): Read {
  const saved = savedValues(config)
  return (key) => pending[key] ?? saved(key)
}

/**
 * Whether a password gets in: password authentication, or keyboard-
 * interactive with PAM behind it, which asks for the same password. Turning
 * the first off and leaving the second on is the commonest way a server
 * still takes passwords while its settings say it does not.
 */
export function passwordsWork(value: Read, usePam: string | undefined) {
  if ((value("passwordauthentication") ?? "yes") !== "no") return true
  return kbdAsksPassword(value, usePam)
}

export function kbdAsksPassword(value: Read, usePam: string | undefined) {
  return (value("kbdinteractiveauthentication") ?? "yes") !== "no" && usePam === "yes"
}

/** How many keys, and in how many accounts. */
export function keyCount(config: SSHDConfig) {
  const usable = config.keyedAccounts.filter((account) => !account.noShell)
  return {
    accounts: usable.length,
    keys: usable.reduce((n, account) => n + account.keys, 0),
    // An AuthorizedKeysCommand hands out keys no file holds: an empty list
    // then says nothing about who has a key.
    known: !config.keySources?.partial,
  }
}

/** The server is answering connections, as far as systemd can tell. */
export function sshRunning(config: SSHDConfig) {
  return config.service ? config.service.running : true
}

/**
 * sshd in a word, for the identity line: stopped before anything else, then
 * the riskiest fact about how a login gets in. As in the overview's
 * `sshReading`, keyboard-interactive with PAM counts as a password.
 */
export function sshVerdict(config: SSHDConfig): { label: string; tone: DotTone } {
  if (!sshRunning(config)) {
    return {
      label: config.service?.active === "failed" ? "failed" : "stopped",
      tone: config.service?.active === "failed" ? "danger" : "stopped",
    }
  }
  const value = savedValues(config)
  const passwords = passwordsWork(value, config.facts?.usePam)
  if (passwords && value("permitrootlogin") === "yes")
    return { label: "Root can sign in", tone: "danger" }
  if (passwords) return { label: "Passwords accepted", tone: "warning" }
  return { label: "Keys only", tone: "running" }
}

/** A word's tone in a table cell: plain, or the warning and danger inks. */
export type WordTone = "default" | "warning" | "danger"

export type SSHWay = {
  id: string
  way: string
  state: string
  tone: WordTone
  detail: string
  /** The directive Change opens: the first of `keys` the server offers. */
  setting?: string
  /** The directives behind the row, for marking it when the draft changes one. */
  keys: string[]
}

const FORWARDS = ["yes", "all", "local"]

/**
 * The ways a login gets in, one row each, as sshd is configured now: public
 * keys, passwords, root, keyboard-interactive when it is on, forwarding, and
 * who may log in when a list narrows it.
 */
export function sshWays(config: SSHDConfig): SSHWay[] {
  const value = savedValues(config)
  const usePam = config.facts?.usePam
  const offered = (keys: string[]) => keys.find((key) => config.settings.some((s) => s.key === key))
  const way = (row: Omit<SSHWay, "setting">): SSHWay => ({ ...row, setting: offered(row.keys) })
  const rows: SSHWay[] = []

  const count = keyCount(config)
  const keysOn = value("pubkeyauthentication") !== "no"
  rows.push(
    way({
      id: "keys",
      way: "Public keys",
      state: keysOn ? "accepted" : "refused",
      tone: keysOn && count.known && count.accounts === 0 ? "warning" : "default",
      detail: !keysOn
        ? "no key is accepted"
        : count.accounts > 0
          ? `${plural(count.keys, "key")} in ${plural(count.accounts, "account")}`
          : count.known
            ? "no account holds one"
            : "from a command",
      keys: ["pubkeyauthentication"],
    }),
  )

  const passwordAuth = value("passwordauthentication") !== "no"
  const viaKbd = !passwordAuth && kbdAsksPassword(value, usePam)
  const empty = value("permitemptypasswords") === "yes"
  rows.push(
    way({
      id: "passwords",
      way: "Passwords",
      state: passwordAuth || viaKbd ? "accepted" : "refused",
      tone:
        empty && (passwordAuth || viaKbd)
          ? "danger"
          : passwordAuth || viaKbd
            ? "warning"
            : "default",
      detail:
        passwordAuth || viaKbd
          ? empty
            ? "an empty one too"
            : viaKbd
              ? "through keyboard-interactive"
              : "a guessed one is a shell"
          : "keys only",
      keys: viaKbd
        ? ["kbdinteractiveauthentication", "passwordauthentication"]
        : ["passwordauthentication", "permitemptypasswords"],
    }),
  )

  const root = value("permitrootlogin") ?? "prohibit-password"
  const passwords = passwordAuth || viaKbd
  rows.push(
    way({
      id: "root",
      way: "Root",
      ...(root === "no"
        ? { state: "refused", tone: "default" as const, detail: "root never signs in" }
        : root === "forced-commands-only"
          ? { state: "commands only", tone: "default" as const, detail: "a key with a command" }
          : root === "yes" && passwords
            ? {
                state: "with a password",
                tone: "danger" as const,
                detail: "the account every bot tries",
              }
            : { state: "keys only", tone: "default" as const, detail: "with a key" }),
      keys: ["permitrootlogin"],
    }),
  )

  if (value("kbdinteractiveauthentication") !== "no") {
    rows.push(
      way({
        id: "kbd",
        way: "Keyboard-interactive",
        state: usePam === "yes" ? "asks for a password" : "accepted",
        tone: usePam === "yes" && !passwordAuth ? "warning" : "default",
        detail: usePam === "yes" ? "through PAM" : "nothing asks without PAM",
        keys: ["kbdinteractiveauthentication"],
      }),
    )
  }

  const forwarding = config.settings.find((s) => s.key === "allowtcpforwarding")?.value
  if (forwarding !== undefined) {
    const gateway = value("gatewayports") === "yes"
    const tunnel = (value("permittunnel") ?? "no") !== "no"
    const agent = value("allowagentforwarding") !== "no"
    const jumps = FORWARDS.includes(forwarding)
    const also = [
      gateway && forwarding !== "no" && "ports open to the network",
      tunnel && "tunnel devices",
      agent && "agent forwarding",
    ].filter(Boolean)
    rows.push(
      way({
        id: "forwarding",
        way: "Forwarding",
        state: jumps ? "jump host" : forwarding === "remote" ? "remote only" : "refused",
        tone: gateway || tunnel ? "warning" : "default",
        detail:
          also.length > 0
            ? jumps
              ? also.join(", ")
              : `${also.join(", ")} still on`
            : jumps
              ? "TCP only"
              : "nothing relayed",
        keys: ["allowtcpforwarding", "gatewayports", "permittunnel", "allowagentforwarding"],
      }),
    )
  }

  const lists = (["allowusers", "allowgroups", "denyusers", "denygroups"] as const)
    .map((key) => ({ key, names: (value(key) ?? "").trim() }))
    .filter((list) => list.names !== "")
  if (lists.length > 0) {
    const allow = lists.filter((list) => list.key.startsWith("allow"))
    const deny = lists.filter((list) => list.key.startsWith("deny"))
    const words = (list: { key: string; names: string }) =>
      list.key.endsWith("groups") ? `group ${list.names}` : list.names
    rows.push(
      way({
        id: "who",
        way: "Who may sign in",
        state: allow.length > 0 ? "listed only" : "all but some",
        tone: "default",
        detail: [...allow.map(words), ...deny.map((list) => `never ${words(list)}`)].join(" · "),
        keys: lists.map((list) => list.key),
      }),
    )
  }
  return rows
}

export type SSHFinding = {
  id: string
  level: "critical" | "warning" | "notice"
  title: string
  /** The directive the button opens in Settings. */
  setting?: string
  /** Or a page the fix is on. */
  href?: string
  verb?: string
  /** Where it is, for a finding with nothing to change from here. */
  at?: string
}

/**
 * What is wrong with how a login gets in, worst first, as one sentence and
 * the directive that changes it. Nothing for the expected answer: a server
 * that takes only keys, with a key, and forwards no more than TCP has none.
 */
export function sshFindings(config: SSHDConfig): SSHFinding[] {
  const value = savedValues(config)
  const usePam = config.facts?.usePam
  const offered = (key: string) => (config.settings.some((s) => s.key === key) ? key : undefined)
  const passwordAuth = value("passwordauthentication") !== "no"
  const viaKbd = !passwordAuth && kbdAsksPassword(value, usePam)
  const passwords = passwordAuth || viaKbd
  const count = keyCount(config)
  const found: SSHFinding[] = []

  if (passwords && value("permitrootlogin") === "yes") {
    found.push({
      id: "root-password",
      level: "critical",
      title: "Root can sign in with a password",
      setting: offered("permitrootlogin"),
    })
  }
  if (passwords && value("permitemptypasswords") === "yes") {
    found.push({
      id: "empty-passwords",
      level: "critical",
      title: "An account with no password can sign in",
      setting: offered("permitemptypasswords"),
    })
  }
  const keysOn = value("pubkeyauthentication") !== "no"
  if (count.known && count.accounts === 0 && keysOn) {
    found.push({
      id: "no-keys",
      level: passwords ? "warning" : "critical",
      title: passwords
        ? "No account holds a key, so passwords cannot be turned off"
        : "No account holds a key and passwords are refused",
      href: "/system-users",
      verb: "Add a key",
    })
  } else if (passwords) {
    found.push({
      id: "passwords",
      level: "warning",
      title: viaKbd
        ? "Passwords still get in through keyboard-interactive"
        : "Passwords are accepted",
      setting: offered(viaKbd ? "kbdinteractiveauthentication" : "passwordauthentication"),
    })
  }
  const forwarding = value("allowtcpforwarding")
  if (forwarding !== "no" && value("gatewayports") === "yes") {
    found.push({
      id: "gateway-ports",
      level: "warning",
      title: "Forwarded ports are open to the whole network",
      setting: offered("gatewayports"),
    })
  }
  if ((value("permittunnel") ?? "no") !== "no") {
    found.push({
      id: "tunnels",
      level: "warning",
      title: "A login can open a tunnel device onto this network",
      setting: offered("permittunnel"),
    })
  }
  const matches = (config.matchBlocks ?? []).filter((block) => !block.own)
  if (matches.length > 0 || (config.hasMatchBlocks && !config.matchBlocks)) {
    const first = matches[0]
    found.push({
      id: "match-blocks",
      level: "notice",
      title:
        matches.length > 1
          ? `${matches.length} Match blocks change these values for some logins`
          : "A Match block changes these values for some logins",
      at: first ? `${first.file}:${first.line}` : undefined,
    })
  }
  return found
}

/** A risky value in a word, for its row in Settings. */
export function riskOf(
  key: string,
  value: string,
  usePam: string | undefined,
): { word: string; tone: "warning" | "danger" } | undefined {
  switch (key) {
    case "permitrootlogin":
      return value === "yes" ? { word: "dangerous", tone: "danger" } : undefined
    case "permitemptypasswords":
      return value === "yes" ? { word: "dangerous", tone: "danger" } : undefined
    case "passwordauthentication":
      return value === "yes" ? { word: "risky", tone: "warning" } : undefined
    case "kbdinteractiveauthentication":
    case "challengeresponseauthentication":
      return value === "yes" && usePam === "yes" ? { word: "risky", tone: "warning" } : undefined
    case "gatewayports":
    case "x11forwarding":
      return value === "yes" ? { word: "risky", tone: "warning" } : undefined
    case "permittunnel":
      return value !== "no" && value !== "" ? { word: "risky", tone: "warning" } : undefined
    default:
      return undefined
  }
}

/** How a choice is drawn: a switch for yes or no, segments for three short words, else a list. */
export function choiceControl(setting: SSHSetting): "switch" | "segments" | "select" {
  const options = setting.options ?? []
  if (options.length === 2 && options.includes("yes") && options.includes("no")) return "switch"
  if (options.length <= 3 && options.every((option) => option.length <= 6)) return "segments"
  return "select"
}

/** What a text control holds when empty, in sshd's words for the default. */
export function placeholderOf(setting: SSHSetting) {
  switch (setting.kind) {
    case "list":
      return "everyone"
    case "methods":
      return "any"
    default:
      return setting.default || undefined
  }
}

/** The ports a staged value adds to the ones sshd listens on now. */
export function addedPorts(config: SSHDConfig, staged: string | undefined) {
  if (staged === undefined) return []
  const now = new Set(config.ports)
  return staged.split(/[\s,]+/).filter((port) => port !== "" && !now.has(port))
}

/**
 * The draft once the apply job it was sent with has finished: a failed or
 * cancelled job put the previous files back, so the change it carried is
 * staged again (under anything staged since), and the reader can fix and
 * save it rather than enter it twice. Undefined while the job runs.
 */
export function draftAfterJob(
  pending: Record<string, string>,
  sent: Record<string, string>,
  status: JobStatus | undefined,
): Record<string, string> | undefined {
  if (status === "succeeded") return pending
  if (status === "failed" || status === "cancelled") return { ...sent, ...pending }
  return undefined
}

/**
 * The Match blocks that set a staged directive: the change is global, and
 * each keeps its own value for whom it matches. The dashboard's own blocks
 * (the backup partners') are left out.
 */
export function matchesSetting(config: SSHDConfig, key: string) {
  return (config.matchBlocks ?? []).filter((block) => !block.own && block.keys?.includes(key))
}
