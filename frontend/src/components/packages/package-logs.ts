import type { ServiceLogSource } from "@/components/logs/service-logs"
import type { HostLogProbe } from "@/components/security/host-logs"

/**
 * Start with changes to individual packages. The host's original transaction
 * history remains available when the reader explicitly selects that file.
 */
export const PACKAGE_LOGS = [
  "/var/log/dpkg.log",
  "/var/log/dnf.rpm.log",
  "/var/log/apt/history.log",
  "/var/log/unattended-upgrades/unattended-upgrades.log",
  "/var/log/unattended-upgrades/unattended-upgrades-dpkg.log",
  "/var/log/apt/term.log",
  "/var/log/dnf.log",
]

/**
 * The package logs this host keeps, in the list's order, each drawn as the
 * distribution's mark. Each is the server's own description of the file,
 * lens and all — it reads every one of them as a package log — so the pane
 * does not ask for it again.
 */
export function packageLogSources(probes: HostLogProbe[], product?: string): ServiceLogSource[] {
  return probes.flatMap((probe) =>
    "source" in probe ? [{ ...probe.source, product, described: true }] : [],
  )
}

/** Whether any of them is a path the server will not read: outside `JD_LOG_ROOTS`. */
export function packageLogsOutsideRoots(probes: HostLogProbe[]) {
  return probes.some((probe) => "refused" in probe && probe.refused === "outside")
}
