import { describe, expect, test } from "bun:test"
import {
  authUnit,
  cores,
  coresOf,
  cronLogSource,
  groupName,
  managerHref,
  ownerKeepsLogs,
  processCaption,
  processHasCommand,
  processStateTone,
  serviceMark,
  uncontrollable,
} from "./shared"
import { toneFor } from "../tone"
import { Clock, Connection, SecureConnection, Servers } from "../icons"

test("service marks keep the unit kind distinct from the service it starts", () => {
  expect(serviceMark("docker.service").id).toBe("docker")
  expect(serviceMark("docker.socket")).toEqual({ id: undefined, fallback: Connection })
  expect(serviceMark("certbot.timer")).toEqual({ id: undefined, fallback: Clock })
  expect(serviceMark("ssh.service").fallback).toBe(SecureConnection)
  expect(serviceMark("ssh-backup.service").fallback).toBe(Servers)
})

// Where a process row says what is supervising it. Every branch is an address
// that has to exist: a wrong one is a dead link on a page that otherwise looks
// right. The container branch moved when a container became its own page.
describe("managerHref", () => {
  test("points at the unit, the app, or the container", () => {
    expect(managerHref({ manager: "systemd", managerName: "nginx.service" })).toBe(
      "/processes/services/nginx.service",
    )
    expect(managerHref({ manager: "pm2", managerName: "api" })).toBe("/processes/pm2/api")
    expect(managerHref({ manager: "container", managerName: "web" })).toBe("/docker/containers/web")
  })

  // The container's name is a path segment now rather than a query value, and
  // compose writes names with a slash in them.
  test("encodes a name that would otherwise open a second segment", () => {
    expect(managerHref({ manager: "container", managerName: "stack/web" })).toBe(
      "/docker/containers/stack%2Fweb",
    )
  })

  test("has nowhere to point for an unsupervised process", () => {
    expect(managerHref({ manager: "none", managerName: "" })).toBeNull()
    expect(managerHref({ manager: "systemd", managerName: "" })).toBeNull()
  })
})

// The units whose journal the server reads to administrators only, as
// `authJournalUnit` names them: a sheet that opened one for anyone else would
// sit on a socket the server refuses, retrying.
describe("authUnit", () => {
  test("is sshd's unit under either name, and its per-connection instances", () => {
    for (const unit of ["ssh.service", "sshd.service", "ssh", "sshd@3-10.0.0.1:22.service"]) {
      expect(authUnit(unit)).toBe(true)
    }
    for (const unit of ["sshguard.service", "nginx.service", "ssh-keygen.service"]) {
      expect(authUnit(unit)).toBe(false)
    }
  })
})

// The Scheduled page's cron log. The unit's journal holds every job and the
// daemon's own lines, so it wins wherever it exists; a Red Hat host with
// rsyslog also has /var/log/cron, which would be the same lines twice.
describe("cronLogSource", () => {
  const journal = { id: "journal:", label: "systemd journal", kind: "journal", rotated: false }
  const cronFile = {
    id: "file:/var/log/cron",
    label: "cron",
    kind: "system",
    path: "/var/log/cron",
    lens: "cron",
    rotated: true,
  }
  const index = (sources, units = []) => ({ sources, units, roots: [], missing: {} })

  test("reads the daemon's unit first", () => {
    const unit = { name: "crond.service", description: "Command Scheduler", active: "active" }
    expect(cronLogSource(index([journal, cronFile], [unit]))?.id).toBe("journal:crond.service")
  })

  test("then a cron file, then the jobs' lines by program", () => {
    expect(cronLogSource(index([journal, cronFile]))?.id).toBe("file:/var/log/cron")
    expect(cronLogSource(index([journal]))?.id).toBe("journal-id:CRON,crond")
  })

  test("has nothing to offer a host with no journal and no file, or no answer yet", () => {
    expect(cronLogSource(index([]))).toBeUndefined()
    expect(cronLogSource(undefined)).toBeUndefined()
    // An API that answered with something else is not a list of sources.
    expect(cronLogSource([])).toBeUndefined()
  })
})

// An empty command line is three different things, and the row said the same
// word for all three: a zombie read as a kernel thread on a host with ten.
describe("processCaption", () => {
  test("names what an empty command line means", () => {
    expect(processCaption({ cmdline: "", state: "sleeping", manager: "kernel" })).toBe(
      "kernel thread",
    )
    expect(processCaption({ cmdline: "", state: "zombie", manager: "session" })).toMatch(/reap/)
    expect(processCaption({ cmdline: "", state: "sleeping", manager: "unmanaged" })).toBe(
      "command line not readable",
    )
    expect(processCaption({ cmdline: "nginx: worker", state: "zombie", manager: "kernel" })).toBe(
      "nginx: worker",
    )
  })
})

describe("uncontrollable", () => {
  test("is a zombie or a kernel thread, and nothing else", () => {
    expect(uncontrollable({ state: "zombie", manager: "session" })).toBe("zombie")
    expect(uncontrollable({ state: "sleeping", manager: "kernel" })).toBe("kernel")
    expect(uncontrollable({ state: "running", manager: "systemd" })).toBeNull()
  })
})

test("coresOf reads a sum against the machine at the same precision", () => {
  expect(coresOf(93.3, 8)).toBe("0.93 of 8 cores")
  expect(coresOf(1245, 64)).toBe("12 of 64 cores")
  expect(coresOf(340, 16)).toBe("3.4 of 16 cores")
  expect(coresOf(0.2, 8)).toBe("0 of 8 cores")
  expect(coresOf(50, 1)).toBe("0.50 of 1 core")
})

describe("cores", () => {
  test("reads a sum of per-core shares as cores", () => {
    expect(cores(340)).toBe("3.4 cores")
    expect(cores(1200)).toBe("12 cores")
    expect(cores(42)).toBe("0.42 cores")
    expect(cores(0.2)).toBe("idle")
  })
})

describe("groupName", () => {
  test("a container by its name, a unit without its suffix", () => {
    const base = { key: "", count: 1, cpuPercent: 0, memory: 0, ioRate: 0, pid: 1 }
    expect(groupName({ ...base, manager: "container", name: "3f9a1c0b7d2e", label: "api" })).toBe(
      "api",
    )
    expect(groupName({ ...base, manager: "container", name: "3f9a1c0b7d2e" })).toBe("3f9a1c0b7d2e")
    expect(groupName({ ...base, manager: "systemd", name: "nginx.service" })).toBe("nginx")
  })
})

test("a blocked or zombie process reads amber, not the danger ink", () => {
  expect(toneFor(processStateTone("blocked"))).toBe("warning")
  expect(toneFor(processStateTone("zombie"))).toBe("warning")
  expect(toneFor(processStateTone("sleeping"))).toBe("stopped")
  expect(toneFor(processStateTone("running"))).toBe("running")
})

// The process page's line holds still: whether it has a command, and whether
// a Logs view exists, are read from the row, never from the owner's later read.
describe("a process's command", () => {
  const row = (over) => ({
    state: "sleeping",
    manager: "unmanaged",
    managerName: "",
    ppid: 1,
    ...over,
  })

  test("an owner that keeps logs gives the Logs view and the command, a PM2 app included", () => {
    for (const manager of ["systemd", "pm2", "container"]) {
      expect(ownerKeepsLogs(row({ manager, managerName: "api" }))).toBe(true)
      expect(processHasCommand(row({ manager, managerName: "api" }))).toBe(true)
    }
    // A manager with no name has nothing to read its log from.
    expect(ownerKeepsLogs(row({ manager: "pm2" }))).toBe(false)
  })

  test("a bare process has only its menu", () => {
    expect(processHasCommand(row({}))).toBe(false)
    expect(processHasCommand(row({ manager: "session", managerName: "tty1" }))).toBe(false)
  })

  test("a zombie's command is its parent, when it has one", () => {
    expect(processHasCommand(row({ state: "zombie" }))).toBe(true)
    expect(processHasCommand(row({ state: "zombie", ppid: 0 }))).toBe(false)
  })
})
