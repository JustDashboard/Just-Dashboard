import type { DotTone } from "@/components/tone"
import type { BackupRestoreVerification } from "@/lib/types"

/**
 * How a run's restore check reads on the Backups page. A check that ended with
 * no verdict on the backup (staging ran out of room, Docker stopped answering,
 * a restart cut it short) could not run: the backup did not fail, so it is not
 * drawn as a failure (#683).
 */
export function restoreCheckStatus(
  v: Pick<BackupRestoreVerification, "state" | "noSpace" | "unreachable" | "interrupted">,
): { tone: DotTone; label: string } {
  if (v.state === "passed") return { tone: "running", label: "Restore check: passed" }
  if (v.state === "running") return { tone: "notice", label: "Restore check: running" }
  if (v.noSpace || v.unreachable || v.interrupted) {
    return { tone: "warning", label: "Restore check: could not run" }
  }
  return { tone: "danger", label: `Restore check: ${v.state.replaceAll("_", " ")}` }
}
