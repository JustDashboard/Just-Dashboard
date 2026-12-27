import type { LogSource, LogSourceIndex, ProcessGroup, ProcessRow } from "@/lib/types"
import { journalIdSource, journalSource } from "@/lib/log/sources"
import type { Tone } from "@/components/tone"
import { unitKind, type UnitKind } from "@/components/procs/service-facts"
import { processProduct, unitProduct } from "@/components/product-logo"
import {
  ArrowLeftRight,
  BookOpen,
  Clock,
  Connection,
  Cpu,
  Crosshair,
  DesktopDevice,
  Download,
  FirewallCheck,
  FolderOpen,
  Globe,
  GridSquare,
  Layers,
  Lifebuoy,
  Logs,
  Puzzle,
  RefreshClockwise,
  RotateClockwise,
  SecureConnection,
  Servers,
  SettingsGear,
  Shield,
  SignIn,
  Terminal,
  Topology,
  type Icon,
} from "@/components/icons"

// Only exact service names have these jobs. A custom ssh-backup or a
// systemd timer keeps its own kind, even when its name begins the same way.
const SERVICE_ICONS = new Map<string, Icon>([
  ["ssh.service", SecureConnection],
  ["sshd.service", SecureConnection],
  ["cron.service", Clock],
  ["crond.service", Clock],
  ["dbus.service", ArrowLeftRight],
  ["systemd-journald.service", Logs],
  ["systemd-resolved.service", Globe],
  ["systemd-networkd.service", Topology],
  ["systemd-logind.service", SignIn],
  ["systemd-timesyncd.service", Clock],
  ["systemd-udevd.service", Cpu],
  ["rsyslog.service", Logs],
  ["unattended-upgrades.service", RefreshClockwise],
  ["snapd.service", Puzzle],
  ["ufw.service", FirewallCheck],
  ["apparmor.service", Shield],
  ["cloud-final.service", SettingsGear],
  ["apt-daily.service", Download],
  ["logrotate.service", RotateClockwise],
  ["man-db.service", BookOpen],
  ["fstrim.service", Layers],
  ["bluetooth.service", Connection],
  ["rescue.service", Lifebuoy],
  ["emergency.service", Terminal],
  ["display-manager.service", DesktopDevice],
])

const KIND_ICONS: Partial<Record<UnitKind, Icon>> = {
  timer: Clock,
  socket: Connection,
  path: FolderOpen,
  target: Crosshair,
  slice: GridSquare,
  mount: Layers,
  automount: Layers,
}

/** The service list and its detail use the same logo and fallback, without loading one another. */
export function serviceMark(name: string) {
  const kind = unitKind(name)
  return {
    id: kind === "service" ? unitProduct(name) : undefined,
    fallback: KIND_ICONS[kind] ?? SERVICE_ICONS.get(name) ?? Servers,
  }
}

/** The word for who supervises a process, as the table and the sheet print it. */
export function managerName(manager: ProcessRow["manager"]): string {
  switch (manager) {
    case "pm2":
      return "PM2"
    case "systemd":
      return "systemd"
    case "container":
      return "Container"
    case "session":
      return "Login session"
    case "kernel":
      return "Kernel"
    default:
      return "Unmanaged"
  }
}

/**
 * Where a process's supervisor is managed from, if this product has a page
 * for it. A systemd child opens its unit, a PM2 child its application, a
 * container child its container — the remedy for a runaway worker is usually
 * on that page rather than on this one.
 */
export function managerHref(process: Pick<ProcessRow, "manager" | "managerName">): string | null {
  if (!process.managerName) return null
  switch (process.manager) {
    case "systemd":
      return `/processes/services/${encodeURIComponent(process.managerName)}`
    case "pm2":
      return `/processes/pm2/${encodeURIComponent(process.managerName)}`
    case "container":
      return `/docker/containers/${encodeURIComponent(process.managerName)}`
    default:
      return null
  }
}

/**
 * Why no signal would reach this process, if none would. A kernel thread
 * ignores signals from user space and a zombie has already exited; both used
 * to take a Kill that reported success and changed nothing.
 */
export function uncontrollable(
  process: Pick<ProcessRow, "state" | "manager">,
): "zombie" | "kernel" | null {
  if (process.state === "zombie") return "zombie"
  if (process.manager === "kernel") return "kernel"
  return null
}

/**
 * Whether what runs the process keeps a log of what it prints: a systemd
 * unit, a PM2 application or a container. Known from the row alone, so a
 * process's Logs view and its command are there from the first read rather
 * than arriving once the owner is read (a PM2 app's read lands later).
 */
export function ownerKeepsLogs(process: Pick<ProcessRow, "manager" | "managerName">): boolean {
  if (!process.managerName) return false
  return (
    process.manager === "systemd" || process.manager === "pm2" || process.manager === "container"
  )
}

/**
 * Whether a process's identity line has a command: a zombie's Open parent,
 * or Logs where its owner keeps them. Decided from the row alone, so the
 * loading line holds a command's place only for a process that will fill it,
 * and no slot appears or leaves under the reader.
 */
export function processHasCommand(
  process: Pick<ProcessRow, "state" | "manager" | "managerName" | "ppid">,
): boolean {
  return (process.state === "zombie" && process.ppid > 0) || ownerKeepsLogs(process)
}

/**
 * The line under a process's name: its command line, or what an empty one
 * means. A kernel thread has none; a zombie's went with its memory; anything
 * else is a command line this account could not read. All three used to say
 * "Kernel worker".
 */
export function processCaption(process: Pick<ProcessRow, "cmdline" | "state" | "manager">) {
  if (process.cmdline) return process.cmdline
  if (process.state === "zombie") return "exited — waiting for its parent to reap it"
  if (process.manager === "kernel") return "kernel thread"
  return "command line not readable"
}

/** The supervisor as the reader knows it: a container by its name, a unit by its own. */
export function ownerName(process: Pick<ProcessRow, "managerName" | "managerLabel">) {
  return process.managerLabel || process.managerName || ""
}

/** A workload's name as the reader knows it. */
export function groupName(group: ProcessGroup): string {
  if (group.manager === "container") return group.label || group.name
  if (group.manager === "systemd") return group.name.replace(/\.service$/, "")
  return group.name
}

/** What a workload is drawn as: the program it runs, or its supervisor's mark. */
export function groupProduct(group: ProcessGroup): string | undefined {
  switch (group.manager) {
    case "systemd":
      return unitProduct(group.name)
    case "container":
      return processProduct(group.label ?? "") ?? "docker"
    case "pm2":
      return "pm2"
    case "kernel":
      return "linux"
    default:
      return processProduct(group.name)
  }
}

/**
 * CPU as cores, for a sum over many processes. A process's share is read
 * against one core, as the table prints it — 100% is a core — and forty
 * renderers summed to 340% read as a number past a ceiling; 3.4 cores reads
 * as what it is.
 */
export function cores(percentOfOneCore: number): string {
  const figure = coresFigure(percentOfOneCore)
  return figure === undefined ? "idle" : `${figure} cores`
}

/** The figure `cores` prints, at its precision, or undefined below a hundredth of a core. */
function coresFigure(percentOfOneCore: number): string | undefined {
  const n = percentOfOneCore / 100
  if (n >= 10) return n.toFixed(0)
  if (n >= 0.995) return n.toFixed(1)
  if (n >= 0.005) return n.toFixed(2)
  return undefined
}

/**
 * The same figure against the machine's cores: "0.93 of 8 cores", at the
 * precision `cores` prints a sum in, so a head and the cards under it agree.
 * Below a hundredth it is "0 of 8 cores", where `cores` says idle: "idle of 8
 * cores" is not a reading.
 */
export function coresOf(percentOfOneCore: number, total: number): string {
  return `${coresFigure(percentOfOneCore) ?? "0"} of ${total} ${total === 1 ? "core" : "cores"}`
}

/**
 * A process state as the one status vocabulary reads it. Blocked (in disk
 * wait) and zombie read amber, as their filter chips do: a process waiting on
 * a disk or not yet reaped is something to look at, not a failure, and since
 * "failed" became red it would have drawn them in the danger ink.
 */
export function processStateTone(state: ProcessRow["state"]): string {
  if (state === "blocked" || state === "zombie") return "paused"
  if (state === "sleeping") return "inactive"
  return state
}

/** The colour a CPU share takes, the same in a cell and on a meter. */
export function cpuTone(percent: number): Tone {
  if (percent >= 50) return "danger"
  if (percent >= 10) return "warning"
  return "default"
}

/** Who can reach a listening address. */
export function reach(address: string) {
  if (!address || address === "0.0.0.0" || address === "::" || address === "*")
    return "every interface"
  if (address.startsWith("127.") || address === "::1") return "this machine only"
  return "one address"
}

/** One process across polls: a PID alone is reused, the pair is not. */
export function processKey(process: { pid: number; createTime: string }): string {
  return `${process.pid}-${process.createTime}`
}

/**
 * sshd's unit under either distribution's name, and the per-connection
 * instances a socket-activated sshd runs as: the units whose journal is
 * login records, which the server reads to administrators only
 * (`authJournalUnit` in `handlers_logs.go`). A page that knows it would be
 * refused says so rather than opening a read that is.
 */
export function authUnit(unit: string): boolean {
  const name = unit.replace(/\.service$/, "")
  return name === "ssh" || name === "sshd" || name.startsWith("ssh@") || name.startsWith("sshd@")
}

/** The names cron's daemon runs under: Debian's, Red Hat's, and cronie's own. */
const CRON_UNITS = ["cron.service", "crond.service", "cronie.service"]

/**
 * Where this host's cron writes what it ran, in the order that reads it
 * best: the daemon's own unit, whose journal holds each job's line and the
 * daemon's; a cron file where syslog splits one out (`/var/log/cron` on Red
 * Hat); or, on a journal with neither, the jobs' lines by program — the same
 * reading the logs page's rail offers. Nothing when the host has none of
 * them, which is a host without cron or without a readable log of it.
 */
export function cronLogSource(index: LogSourceIndex | undefined): LogSource | undefined {
  if (!index || !Array.isArray(index.sources)) return undefined
  const unit = index.units?.find((u) => CRON_UNITS.includes(u.name))
  if (unit) {
    return { id: journalSource(unit.name), label: unit.name, kind: "journal", rotated: false }
  }
  const file = index.sources.find((s) => s.path && s.lens === "cron")
  if (file) return file
  if (index.sources.some((s) => s.kind === "journal")) {
    return {
      id: journalIdSource(["CRON", "crond"]),
      label: "cron",
      kind: "journal-id",
      rotated: false,
    }
  }
  return undefined
}
