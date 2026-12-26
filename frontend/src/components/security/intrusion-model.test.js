import { expect, test } from "bun:test"
import { grouped } from "@/lib/format"
import {
  crowdsecStanding,
  engineNote,
  fail2banFault,
  fail2banSilentWord,
  fail2banStanding,
  intrusionFindings,
  jailState,
  policyFindingTitle,
  policyWords,
  posture,
  presentEngines,
  spanWords,
  standings,
  suricataStanding,
  tabFor,
  visibleTabs,
} from "./intrusion-model"

const jail = (over = {}) => ({
  name: "sshd",
  currentlyFailed: 0,
  totalFailed: 0,
  currentlyBanned: 0,
  totalBanned: 0,
  bannedIps: [],
  fileList: ["/var/log/auth.log"],
  ...over,
})
const running = { available: true, running: true, jails: [jail({ currentlyBanned: 2 })] }
const stopped = { available: true, running: false, jails: [] }
const missing = { available: false, running: false, jails: [] }
const crowdsec = (over = {}) => ({
  installed: true,
  active: true,
  decisions: [{}, {}],
  alerts: [],
  bouncers: [{}],
  enforcement: { state: "enforcing" },
  ...over,
})
const suricata = (over = {}) => ({
  installed: true,
  active: true,
  mode: "ids",
  scanned: 214,
  ...over,
})
const absent = { installed: false, active: false, decisions: [], alerts: [], bouncers: [] }
const all = (reads) => standings({ admin: true, ...reads })

test("fail2ban says what it holds, and a jail on a missing log is no protection", () => {
  expect(fail2banStanding(running)).toMatchObject({
    kind: "watching",
    tone: "running",
    count: "2 banned now · 1 jail",
    figure: { value: 2, unit: "banned now", more: "1 jail" },
  })
  expect(fail2banStanding(stopped)).toMatchObject({ kind: "stopped", word: "not running" })
  expect(fail2banStanding(missing).kind).toBe("absent")
  expect(fail2banStanding(undefined).kind).toBe("unknown")
  // Running and banning nobody: every file it watches is not on this host.
  const blind = { ...running, jails: [jail({ missing: ["/var/log/auth.log"] })] }
  expect(fail2banStanding(blind)).toMatchObject({ kind: "failing", word: "reads nothing" })
  expect(fail2banStanding({ ...running, jails: [] })).toMatchObject({
    kind: "failing",
    word: "no jail",
  })
  // A journal jail has no files to miss.
  const journal = { ...running, jails: [jail({ fileList: [], journalMatch: "_COMM=sshd" })] }
  expect(fail2banStanding(journal).kind).toBe("watching")
})

test("a jail's state is the worst thing true of it, never watching when it reads nothing", () => {
  expect(jailState(jail())).toEqual({ tone: "running", word: "watching" })
  expect(jailState(jail({ currentlyBanned: 1200 }))).toEqual({
    tone: "warning",
    word: "1,200 banned now",
  })
  // Every file it names is missing: it bans nobody, whatever it holds from before.
  expect(jailState(jail({ currentlyBanned: 3, missing: ["/var/log/auth.log"] }))).toEqual({
    tone: "danger",
    word: "reads nothing",
  })
  // One of two files missing still reads the other.
  expect(
    jailState(jail({ fileList: ["/var/log/a", "/var/log/b"], missing: ["/var/log/a"] })).word,
  ).toBe("watching")
  // A journal jail has no file to miss, and is watching.
  expect(jailState(jail({ fileList: [], journalMatch: "_COMM=sshd" })).word).toBe("watching")
  // fail2ban would not report on it: its zeros are not a reading.
  expect(jailState(jail({ error: "Sorry but the jail 'sshd' does not exist" }))).toEqual({
    tone: "warning",
    word: "not answering",
  })
})

test("an installed fail2ban that systemd says is up is not answering, not stopped", () => {
  const silent = (unit) => ({ ...stopped, fault: unit ? { unit } : undefined })
  expect(fail2banSilentWord(silent())).toBe("not running")
  expect(fail2banSilentWord(silent("failed"))).toBe("not running")
  expect(fail2banSilentWord(silent("inactive"))).toBe("not running")
  expect(fail2banSilentWord(silent("active"))).toBe("not answering")
  expect(fail2banSilentWord(silent("activating"))).toBe("not answering")
  expect(fail2banStanding(silent("active"))).toMatchObject({
    kind: "stopped",
    word: "not answering",
  })
})

test("CrowdSec is watching only where its verdict says decisions are dropped", () => {
  expect(crowdsecStanding(crowdsec())).toMatchObject({
    kind: "watching",
    tone: "running",
    word: "enforcing",
    count: "2 decisions · 1 bouncer",
    figure: { value: 2, unit: "decisions", more: "1 bouncer" },
  })
  expect(crowdsecStanding(crowdsec({ enforcement: { state: "degraded" } }))).toMatchObject({
    kind: "failing",
    tone: "danger",
    word: "not dropping",
  })
  expect(crowdsecStanding(crowdsec({ enforcement: { state: "partial" } }))).toMatchObject({
    kind: "watching",
    tone: "notice",
    word: "HTTP only",
  })
  // A server that sends no verdict is not evidence of protection.
  expect(crowdsecStanding(crowdsec({ enforcement: undefined })).word).toBe("unverified")
  expect(crowdsecStanding(crowdsec({ active: false })).kind).toBe("stopped")
  expect(crowdsecStanding(absent).kind).toBe("absent")
})

test("CrowdSec's count holds the community and a cut list is said as one", () => {
  const counts = { local: 2, manual: 1, community: 15002, lists: 900, other: 0, listNames: [] }
  expect(crowdsecStanding(crowdsec({ counts })).count).toBe("15,905 decisions · 1 bouncer")
  const cut = Array.from({ length: 500 }, () => ({}))
  expect(crowdsecStanding(crowdsec({ decisions: cut, decisionsCapped: true })).count).toBe(
    "500+ decisions · 1 bouncer",
  )
})

/** A card's figure as its words begin: "2 banned now", "500+ decisions". */
const headline = ({ figure }) =>
  `${grouped(figure.value)}${figure.atLeast ? "+" : ""} ${figure.unit}`
/** The card's large figure and the words the rest of the page says agree. */
const agrees = (standing) => expect(standing.count).toStartWith(headline(standing))

test("an engine card's figure is what its words say, a cut list's with a +", () => {
  const counts = { local: 2, manual: 1, community: 15002, lists: 900, other: 0, listNames: [] }
  const cut = Array.from({ length: 500 }, () => ({}))

  // The engine's own count holds the community and the lists, and is whole.
  const counted = crowdsecStanding(crowdsec({ counts }))
  expect(counted.figure).toEqual({
    value: 15905,
    atLeast: false,
    unit: "decisions",
    more: "1 bouncer",
  })
  agrees(counted)
  // The count wins over a cut list: it is never only a floor.
  const countedCut = crowdsecStanding(crowdsec({ counts, decisions: cut, decisionsCapped: true }))
  expect(countedCut.figure).toEqual(counted.figure)
  expect(countedCut.count).toBe("15,905 decisions · 1 bouncer")
  // A count below what was listed is not believed over the list.
  const behind = { ...counts, community: 0, lists: 0 }
  expect(crowdsecStanding(crowdsec({ counts: behind, decisions: cut })).figure.value).toBe(500)

  // Without a count, a cut list is its floor, drawn "500+".
  const floor = crowdsecStanding(crowdsec({ decisions: cut, decisionsCapped: true }))
  expect(floor.figure).toEqual({ value: 500, atLeast: true, unit: "decisions", more: "1 bouncer" })
  expect(floor.count).toBe("500+ decisions · 1 bouncer")
  agrees(floor)
  // One is singular, unless it is the floor of a cut list.
  const one = crowdsecStanding(crowdsec({ decisions: [{}], bouncers: [{}, {}] }))
  expect(one.figure).toEqual({ value: 1, atLeast: false, unit: "decision", more: "2 bouncers" })
  agrees(one)
  const oneCut = crowdsecStanding(crowdsec({ decisions: [{}], decisionsCapped: true }))
  expect(oneCut.figure).toMatchObject({ value: 1, atLeast: true, unit: "decisions" })
  agrees(oneCut)
  // A stopped or failing CrowdSec keeps what it holds as its figure.
  const stoppedOne = crowdsecStanding(crowdsec({ active: false }))
  expect(stoppedOne.kind).toBe("stopped")
  expect(stoppedOne.figure).toMatchObject({ value: 2, unit: "decisions" })
  agrees(stoppedOne)
  const failing = crowdsecStanding(crowdsec({ enforcement: { state: "degraded" } }))
  expect(failing.kind).toBe("failing")
  agrees(failing)

  // Suricata: one alert, and a stopped one keeps its figure.
  const single = suricataStanding(suricata({ scanned: 1 }), true)
  expect(single.figure).toEqual({ value: 1, unit: "alert scanned" })
  expect(single.count).toBe("1 alert scanned")
  agrees(single)
  agrees(suricataStanding(suricata({ scanned: 12000 }), true))
  const quiet = suricataStanding(suricata({ active: false }), true)
  expect(quiet).toMatchObject({ kind: "stopped", figure: { value: 214, unit: "alerts scanned" } })
  agrees(quiet)

  // fail2ban: a figure only where it is watching; stopped or failing it has none.
  agrees(fail2banStanding(running))
  const many = { ...running, jails: [jail({ currentlyBanned: 1200 }), jail({ name: "nginx" })] }
  expect(fail2banStanding(many).figure).toEqual({
    value: 1200,
    unit: "banned now",
    more: "2 jails",
  })
  agrees(fail2banStanding(many))
  expect(fail2banStanding(stopped).figure).toBeUndefined()
  expect(fail2banStanding({ ...running, jails: [] }).figure).toBeUndefined()
  const blind = { ...running, jails: [jail({ missing: ["/var/log/auth.log"] })] }
  expect(fail2banStanding(blind).figure).toBeUndefined()
})

test("a card with no figure says why in a few words, never a bare dash", () => {
  const note = (standing) => engineNote(standing)
  expect(note(fail2banStanding(undefined))).toBeUndefined()
  expect(note(fail2banStanding(missing))).toBe("not on this server")
  expect(note(crowdsecStanding(absent))).toBe("not on this server")
  expect(note(suricataStanding(undefined, false))).toBe("administrators only")
  expect(note(standings({ admin: true, failed: { crowdsec: true } })[1])).toBe("open it to see why")
  // Stopped, it bans nobody; up and silent, its view says why.
  expect(note(fail2banStanding(stopped))).toBe("bans nobody while stopped")
  const silent = { ...stopped, fault: { unit: "active" } }
  expect(note(fail2banStanding(silent))).toBe("open it to see why")
  // Running and protecting nothing, it says how many jails it has.
  expect(note(fail2banStanding({ ...running, jails: [] }))).toBe("bans nobody without a jail")
})

test("Suricata says whether it can drop, and is closed to a reader", () => {
  expect(suricataStanding(suricata(), true)).toMatchObject({
    kind: "watching",
    word: "only reads",
    count: "214 alerts scanned",
    figure: { value: 214, unit: "alerts scanned" },
  })
  expect(suricataStanding(suricata({ mode: "ips" }), true).word).toBe("can drop")
  expect(suricataStanding(suricata({ active: false }), true).kind).toBe("stopped")
  expect(suricataStanding(undefined, true).kind).toBe("unknown")
  expect(suricataStanding(undefined, false)).toMatchObject({ kind: "closed" })
})

test("old addresses land where their view now lives", () => {
  expect(tabFor(null)).toBe("overview")
  expect(tabFor("blocked")).toBe("overview")
  expect(tabFor("jails")).toBe("fail2ban")
  expect(tabFor("suricata")).toBe("suricata")
  expect(tabFor("log")).toBe("log")
  expect(tabFor("nonsense")).toBe("overview")
})

test("an engine that is not installed is no tab, unless the address asks for it", () => {
  const onlyFail2ban = all({
    fail2ban: running,
    crowdsec: absent,
    suricata: suricata({ installed: false }),
  })
  expect(visibleTabs(onlyFail2ban, "overview", [])).toEqual(["overview", "fail2ban", "log"])
  expect(visibleTabs(onlyFail2ban, "crowdsec", [])).toEqual([
    "overview",
    "fail2ban",
    "crowdsec",
    "log",
  ])
  // A stopped engine is installed, and its view is where Start is.
  const stoppedOne = all({ fail2ban: stopped, crowdsec: crowdsec(), suricata: suricata() })
  expect(visibleTabs(stoppedOne, "overview", [])).toEqual([
    "overview",
    "fail2ban",
    "crowdsec",
    "suricata",
    "log",
  ])
  // None at all: the Overview alone, with its finding and the three engine cards.
  const none = all({
    fail2ban: missing,
    crowdsec: absent,
    suricata: suricata({ installed: false }),
  })
  expect(visibleTabs(none, "overview", ["fail2ban"])).toEqual(["overview"])
  // A reader is never shown Suricata, which is not asked after for them.
  const reader = standings({ admin: false, fail2ban: running, crowdsec: crowdsec() })
  expect(visibleTabs(reader, "overview", ["suricata"])).toEqual([
    "overview",
    "fail2ban",
    "crowdsec",
    "log",
  ])
})

test("while the reads are out the strip is what it was the last time, so it holds still", () => {
  const reading = all({})
  expect(visibleTabs(reading, "overview", ["fail2ban", "crowdsec"])).toEqual([
    "overview",
    "fail2ban",
    "crowdsec",
    "log",
  ])
  expect(visibleTabs(reading, "overview", [])).toEqual(["overview"])
  expect(presentEngines(reading)).toBeUndefined()
  const landed = all({
    fail2ban: running,
    crowdsec: crowdsec(),
    suricata: suricata({ installed: false }),
  })
  expect(presentEngines(landed)).toEqual(["fail2ban", "crowdsec"])
  // A read that failed keeps its tab: the view says what went wrong.
  const failed = standings({
    admin: true,
    fail2ban: running,
    suricata: suricata({ installed: false }),
    failed: { crowdsec: true },
  })
  expect(visibleTabs(failed, "overview", [])).toContain("crowdsec")
})

test("the page's state is the worst thing true of its engines", () => {
  const state = (reads) => posture(all(reads))
  expect(state({ fail2ban: running, crowdsec: crowdsec(), suricata: suricata() })).toEqual({
    tone: "running",
    label: "3 engines watching",
  })
  expect(
    state({
      fail2ban: stopped,
      crowdsec: crowdsec({ enforcement: { state: "unenforced" } }),
      suricata: suricata(),
    }),
  ).toEqual({ tone: "danger", label: "CrowdSec not enforcing" })
  expect(state({ fail2ban: stopped, crowdsec: crowdsec(), suricata: suricata() })).toEqual({
    tone: "warning",
    label: "fail2ban not running",
  })
  // Its unit is up and its socket silent: said as such on the page's line.
  const silent = { ...stopped, fault: { unit: "active" } }
  expect(state({ fail2ban: silent, crowdsec: crowdsec(), suricata: suricata() })).toEqual({
    tone: "warning",
    label: "fail2ban not answering",
  })
  expect(
    state({ fail2ban: stopped, crowdsec: crowdsec(), suricata: suricata({ active: false }) }),
  ).toEqual({ tone: "warning", label: "2 engines not running" })
  expect(
    state({ fail2ban: missing, crowdsec: absent, suricata: suricata({ installed: false }) }),
  ).toEqual({ tone: "stopped", label: "No engine installed" })
  expect(state({ fail2ban: running })).toBeUndefined()
})

test("fail2ban's fault says why it is silent and offers what fixes it", () => {
  expect(fail2banFault({ unit: "inactive" })).toMatchObject({
    title: "fail2ban is stopped",
    remedy: { kind: "start" },
  })
  expect(fail2banFault({ unit: "failed", reason: "socket" })).toMatchObject({
    title: "fail2ban stopped on an error",
    remedy: { kind: "start" },
  })
  // Debian 12 as shipped on a host without rsyslog: Start would fail again.
  expect(
    fail2banFault({ unit: "failed", reason: "missing-log", jail: "sshd", journal: true }),
  ).toMatchObject({
    title: "fail2ban will not start: the sshd jail's log is missing",
    remedy: { kind: "journal", jail: "sshd" },
  })
  expect(
    fail2banFault({ unit: "failed", reason: "missing-log", jail: "nginx-http-auth" }).remedy,
  ).toEqual({ kind: "none" })
  expect(
    fail2banFault({ unit: "failed", reason: "config", said: "Failed during configuration: x" }),
  ).toMatchObject({ title: "fail2ban's configuration does not load", remedy: { kind: "none" } })
  expect(fail2banFault({ unit: "active", reason: "socket" })).toMatchObject({
    title: "fail2ban is running and not answering",
    remedy: { kind: "none" },
  })
  expect(fail2banFault(undefined).title).toBe("fail2ban is not answering")
})

test("only the retry warning takes the running and saved limits from the policy", () => {
  const warning = { level: "warning", text: "maxretry changes on restart." }
  const retry = { key: "maxretry", running: "5", dropIn: "3", drift: true }
  expect(policyFindingTitle(warning, [retry])).toBe("5 attempts now, 3 after restart")
  expect(policyFindingTitle(warning, [{ ...retry, running: "1", dropIn: "8" }])).toBe(
    "1 attempt now, 8 after restart",
  )
  expect(policyFindingTitle({ level: "critical", text: "No blocking action." }, [retry])).toBe(
    "Its bans do not stop the traffic",
  )
  expect(policyFindingTitle({ ...warning, text: "No log to watch." }, [retry])).toBe("Jail policy")
  expect(policyFindingTitle(warning, [{ ...retry, drift: false }])).toBe("Jail policy")
  expect(policyFindingTitle(warning, [{ ...retry, dropIn: undefined }])).toBe("Jail policy")
  expect(policyFindingTitle(warning, undefined)).toBe("Jail policy")
})

test("a policy reads as words", () => {
  expect(spanWords(600)).toBe("10 min")
  expect(spanWords(7200)).toBe("2 h")
  expect(spanWords(5400)).toBe("1 h 30 min")
  expect(spanWords(86_400)).toBe("1 day")
  expect(spanWords(-1)).toBe("forever")
  expect(spanWords(undefined)).toBeUndefined()
  expect(policyWords({ maxRetry: 5, findTime: 600, banTime: 7200 })).toBe("5 in 10 min, 2 h ban")
  expect(policyWords({ maxRetry: 3, findTime: 600, banTime: -1 })).toBe(
    "3 in 10 min, banned for good",
  )
  expect(policyWords({})).toBeUndefined()
})

const blocks = (entries) => ({
  entries,
  distinct: entries.length,
  duplicated: 0,
  covered: 0,
  communityOnly: 0,
  truncated: false,
  engines: [],
})

test("the Overview's findings are each something to do", () => {
  const engines = all({ fail2ban: running, crowdsec: crowdsec(), suricata: suricata() })
  expect(intrusionFindings({ engines, fail2ban: running })).toEqual([])

  // The reader's own address inside a range somebody blocked.
  const held = blocks([
    {
      value: "100.64.0.0/10",
      range: true,
      engines: ["firewall"],
      sources: [{ engine: "firewall", ref: "3" }],
    },
  ])
  const own = intrusionFindings({
    engines,
    fail2ban: running,
    blocks: held,
    client: "100.110.34.9",
  })
  expect(own[0]).toMatchObject({
    id: "own-address",
    level: "critical",
    detail: "100.110.34.9 is held by firewall rule 3.",
    remedy: { kind: "release" },
  })

  const none = all({
    fail2ban: missing,
    crowdsec: absent,
    suricata: suricata({ installed: false }),
  })
  expect(intrusionFindings({ engines: none, fail2ban: missing }).map((f) => f.id)).toEqual([
    "no-engine",
  ])

  const debian12 = {
    ...stopped,
    fault: { unit: "failed", reason: "missing-log", jail: "sshd", journal: true },
  }
  expect(
    intrusionFindings({
      engines: all({ fail2ban: debian12, crowdsec: absent }),
      fail2ban: debian12,
    }),
  ).toContainEqual(expect.objectContaining({ id: "fail2ban-stopped", label: "Read the journal" }))

  const blind = { ...running, jails: [jail({ missing: ["/var/log/auth.log"] })] }
  expect(intrusionFindings({ engines: all({ fail2ban: blind }), fail2ban: blind })).toContainEqual(
    expect.objectContaining({ id: "jail-missing-sshd", remedy: { kind: "journal", jail: "sshd" } }),
  )

  const sessions = {
    ...running,
    jails: [jail({ fileList: [], journalMatch: "_COMM=sshd", missesSessions: true })],
  }
  expect(
    intrusionFindings({ engines: all({ fail2ban: sessions }), fail2ban: sessions })[0].id,
  ).toBe("jail-sessions-sshd")

  const unenforced = all({
    fail2ban: running,
    crowdsec: crowdsec({ enforcement: { state: "stale" } }),
  })
  expect(intrusionFindings({ engines: unenforced, fail2ban: running })[0].id).toBe(
    "crowdsec-unenforced",
  )
})

test("passwords on SSH are a finding only where no jail watches it", () => {
  const nginxOnly = {
    ...running,
    jails: [jail({ name: "nginx-http-auth", fileList: ["/var/log/nginx/error.log"] })],
  }
  const engines = all({ fail2ban: nginxOnly, crowdsec: absent })
  expect(
    intrusionFindings({ engines, fail2ban: nginxOnly, sshPasswords: true }).map((f) => f.id),
  ).toEqual(["ssh-passwords"])
  // An sshd jail is the answer, whatever its name.
  const journal = { ...running, jails: [jail({ name: "ssh-journal", fileList: [] })] }
  expect(
    intrusionFindings({
      engines: all({ fail2ban: journal }),
      fail2ban: journal,
      sshPasswords: true,
    }),
  ).toEqual([])
  expect(intrusionFindings({ engines, fail2ban: nginxOnly, sshPasswords: false })).toEqual([])
})

test("an engine whose read failed is not read, and the page stops waiting on it", () => {
  const engines = standings({
    admin: true,
    fail2ban: running,
    crowdsec: undefined,
    suricata: suricata(),
    failed: { crowdsec: true },
  })
  expect(engines[1]).toMatchObject({ kind: "unread", word: "not read" })
  expect(posture(engines)).toEqual({ tone: "warning", label: "CrowdSec not read" })
  // A read that has answered since is believed over the failure before it.
  expect(standings({ admin: true, fail2ban: running, failed: { fail2ban: true } })[0].kind).toBe(
    "watching",
  )
})
