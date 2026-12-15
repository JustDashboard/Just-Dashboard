import { expect, test } from "bun:test"
import {
  addedPorts,
  choiceControl,
  draftAfterJob,
  matchesSetting,
  passwordsWork,
  riskOf,
  settingGroup,
  sshFindings,
  sshVerdict,
  sshWays,
} from "./ssh-model"

const config = (settings, over = {}) => ({
  available: true,
  source: "/usr/sbin/sshd -T",
  settings: Object.entries(settings).map(([key, value]) => ({
    key,
    label: key,
    value,
    detail: "",
    kind: "choice",
  })),
  ports: ["22"],
  keyedAccounts: [{ user: "ubuntu", keys: 1 }],
  hasMatchBlocks: false,
  facts: { usePam: "yes" },
  ...over,
})

const KEYS_ONLY = {
  passwordauthentication: "no",
  kbdinteractiveauthentication: "no",
  pubkeyauthentication: "yes",
  permitrootlogin: "prohibit-password",
  permitemptypasswords: "no",
  allowtcpforwarding: "yes",
  gatewayports: "no",
  permittunnel: "no",
}

test("a server that takes only keys, with a key, has nothing to say", () => {
  expect(sshFindings(config(KEYS_ONLY))).toEqual([])
  expect(sshVerdict(config(KEYS_ONLY))).toEqual({ label: "Keys only", tone: "running" })
})

test("keyboard-interactive with PAM is a password, and without PAM it is not", () => {
  const value = (s) => (key) => s[key]
  const kbd = { ...KEYS_ONLY, kbdinteractiveauthentication: "yes" }
  expect(passwordsWork(value(kbd), "yes")).toBe(true)
  expect(passwordsWork(value(kbd), "no")).toBe(false)
  // A directive the server did not send is sshd's default, which is yes.
  expect(passwordsWork(() => undefined, "no")).toBe(true)

  const found = sshFindings(config(kbd))
  expect(found.map((f) => f.id)).toEqual(["passwords"])
  expect(found[0].setting).toBe("kbdinteractiveauthentication")
  expect(found[0].title).toMatch(/keyboard-interactive/)
  expect(sshVerdict(config(kbd)).label).toBe("Passwords accepted")
  expect(sshVerdict(config(kbd, { facts: { usePam: "no" } })).label).toBe("Keys only")

  const ways = sshWays(config(kbd))
  expect(ways.find((w) => w.id === "passwords")).toMatchObject({
    state: "accepted",
    detail: "through keyboard-interactive",
    setting: "kbdinteractiveauthentication",
  })
  expect(ways.find((w) => w.id === "kbd")).toMatchObject({ state: "asks for a password" })
})

test("findings come worst first, each with the directive that changes it", () => {
  const found = sshFindings(
    config({
      ...KEYS_ONLY,
      passwordauthentication: "yes",
      permitrootlogin: "yes",
      permitemptypasswords: "yes",
      gatewayports: "yes",
      permittunnel: "ethernet",
    }),
  )
  expect(found.map((f) => [f.id, f.level, f.setting])).toEqual([
    ["root-password", "critical", "permitrootlogin"],
    ["empty-passwords", "critical", "permitemptypasswords"],
    ["passwords", "warning", "passwordauthentication"],
    ["gateway-ports", "warning", "gatewayports"],
    ["tunnels", "warning", "permittunnel"],
  ])
})

test("with no key anywhere the finding sends the reader to add one", () => {
  const none = { keyedAccounts: [] }
  const passwords = sshFindings(config({ ...KEYS_ONLY, passwordauthentication: "yes" }, none))
  expect(passwords.map((f) => f.id)).toEqual(["no-keys"])
  expect(passwords[0]).toMatchObject({ level: "warning", href: "/system-users", verb: "Add a key" })
  // Passwords refused and no key: nobody can sign in.
  expect(sshFindings(config(KEYS_ONLY, none))[0]).toMatchObject({
    id: "no-keys",
    level: "critical",
  })
  // An account whose shell refuses logins holds no usable key.
  const noShell = { keyedAccounts: [{ user: "git", keys: 3, noShell: true }] }
  expect(sshFindings(config(KEYS_ONLY, noShell)).map((f) => f.id)).toEqual(["no-keys"])
  // Keys from a command cannot be counted: no claim either way.
  const partial = {
    keyedAccounts: [],
    keySources: { files: [], command: "/usr/bin/userdbctl", partial: true },
  }
  expect(sshFindings(config(KEYS_ONLY, partial))).toEqual([])
  expect(sshWays(config(KEYS_ONLY, partial))[0].detail).toBe("from a command")
})

test("a Match block is a notice with where it is, and the dashboard's own is not one", () => {
  const blocks = {
    hasMatchBlocks: true,
    matchBlocks: [
      { criteria: "User backup", file: "/etc/ssh/sshd_config.d/10-peers.conf", line: 3, own: true },
      { criteria: "Address 198.51.100.0/24", file: "/etc/ssh/sshd_config", line: 120 },
    ],
  }
  expect(sshFindings(config(KEYS_ONLY, blocks))).toEqual([
    {
      id: "match-blocks",
      level: "notice",
      title: "A Match block changes these values for some logins",
      at: "/etc/ssh/sshd_config:120",
    },
  ])
  expect(sshFindings(config(KEYS_ONLY, { matchBlocks: [blocks.matchBlocks[0]] }))).toEqual([])
})

test("a stopped sshd says so before how a login gets in", () => {
  const stopped = { service: { unit: "sshd.service", active: "inactive", running: false } }
  expect(sshVerdict(config(KEYS_ONLY, stopped))).toEqual({ label: "stopped", tone: "stopped" })
  const failed = { service: { unit: "ssh.service", active: "failed", running: false } }
  expect(sshVerdict(config(KEYS_ONLY, failed))).toEqual({ label: "failed", tone: "danger" })
  // A socket holding the port answers while the service sleeps.
  const socket = { service: { unit: "ssh.service", active: "inactive", running: true } }
  expect(sshVerdict(config(KEYS_ONLY, socket)).label).toBe("Keys only")
})

test("the ways table reads root, forwarding and who may sign in in words", () => {
  const ways = sshWays(
    config({
      ...KEYS_ONLY,
      passwordauthentication: "yes",
      permitrootlogin: "yes",
      gatewayports: "yes",
      allowusers: "ubuntu deploy@198.51.100.7",
      allowgroups: "ops",
      denyusers: "guest",
    }),
  )
  expect(ways.map((w) => w.id)).toEqual(["keys", "passwords", "root", "forwarding", "who"])
  expect(ways.find((w) => w.id === "root")).toMatchObject({
    state: "with a password",
    tone: "danger",
  })
  expect(ways.find((w) => w.id === "forwarding")).toMatchObject({
    state: "jump host",
    tone: "warning",
    detail: "ports open to the network, agent forwarding",
  })
  expect(ways.find((w) => w.id === "who")).toMatchObject({
    state: "listed only",
    detail: "ubuntu deploy@198.51.100.7 · group ops · never guest",
  })
  // Forwarding refused: what is still on says so.
  const refused = sshWays(
    config({ ...KEYS_ONLY, allowtcpforwarding: "no", gatewayports: "yes", permittunnel: "yes" }),
  ).find((w) => w.id === "forwarding")
  expect(refused).toMatchObject({
    state: "refused",
    detail: "tunnel devices, agent forwarding still on",
  })
  // Root with a key only, once passwords are off.
  expect(sshWays(config({ ...KEYS_ONLY, permitrootlogin: "yes" }))[2].state).toBe("keys only")
  // A server that sends no forwarding directive has no forwarding row.
  const bare = config({ passwordauthentication: "no" })
  expect(sshWays(bare).some((w) => w.id === "forwarding")).toBe(false)
  // A row's Change opens only a directive the server offers.
  expect(sshWays(bare).find((w) => w.id === "root").setting).toBeUndefined()
})

test("a risky value is one word in its tone", () => {
  expect(riskOf("permitrootlogin", "yes")).toEqual({ word: "dangerous", tone: "danger" })
  expect(riskOf("permitrootlogin", "prohibit-password")).toBeUndefined()
  expect(riskOf("passwordauthentication", "yes")).toEqual({ word: "risky", tone: "warning" })
  expect(riskOf("kbdinteractiveauthentication", "yes", "no")).toBeUndefined()
  expect(riskOf("kbdinteractiveauthentication", "yes", "yes")?.word).toBe("risky")
  expect(riskOf("permittunnel", "point-to-point")?.word).toBe("risky")
  expect(riskOf("maxauthtries", "10")).toBeUndefined()
})

test("groups, controls and the ports a move adds", () => {
  expect(settingGroup({ key: "x11forwarding" })).toBe("Forwarding")
  expect(settingGroup({ key: "port", group: "Access" })).toBe("Access")
  expect(settingGroup({ key: "maxstartups", group: "Nonsense" })).toBe("Sessions")
  expect(choiceControl({ options: ["no", "yes"] })).toBe("switch")
  expect(choiceControl({ options: ["no", "clientspecified", "yes"] })).toBe("select")
  expect(choiceControl({ options: ["no", "local", "yes"] })).toBe("segments")
  expect(addedPorts(config({}, { ports: ["22"] }), "22 2222")).toEqual(["2222"])
  expect(addedPorts(config({}, { ports: ["22"] }), undefined)).toEqual([])
})

test("an apply job that fails stages its change again, under anything staged since", () => {
  const sent = { passwordauthentication: "no", port: "2222" }
  expect(draftAfterJob({}, sent, "running")).toBeUndefined()
  expect(draftAfterJob({ port: "2200" }, sent, "failed")).toEqual({
    passwordauthentication: "no",
    port: "2200",
  })
  expect(draftAfterJob({}, sent, "cancelled")).toEqual(sent)
  const later = { x11forwarding: "no" }
  expect(draftAfterJob(later, sent, "succeeded")).toBe(later)
})

test("the Match blocks that keep their own value of a staged directive", () => {
  const blocks = [
    {
      criteria: "Address 198.51.100.0/24",
      file: "/etc/ssh/sshd_config",
      line: 40,
      keys: ["passwordauthentication"],
    },
    {
      criteria: "User backup",
      file: "/etc/ssh/sshd_config.d/99-just-dashboard-peers.conf",
      line: 1,
      own: true,
      keys: ["passwordauthentication"],
    },
    { criteria: "User git", file: "/etc/ssh/sshd_config", line: 50, keys: ["x11forwarding"] },
    { criteria: "Group old", file: "/etc/ssh/sshd_config", line: 60 },
  ]
  const c = config({}, { matchBlocks: blocks })
  expect(matchesSetting(c, "passwordauthentication").map((b) => b.line)).toEqual([40])
  expect(matchesSetting(c, "permitrootlogin")).toEqual([])
  expect(matchesSetting(config({}), "passwordauthentication")).toEqual([])
})
