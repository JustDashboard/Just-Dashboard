import type { MountStats } from "@/lib/types"
import { utilisationTone } from "@/components/meter"

/**
 * The few filesystems a page has room for, in the order they are mounted.
 *
 * One past a line comes first, because that is the finding; then the root,
 * which every server is known by; then the largest. Picked by how full they
 * are, a small boot partition stood where a 5 TB share with little on it did
 * not, and the share is the one its operator looks for.
 */
export function pickFilesystems(mounts: MountStats[], limit: number): MountStats[] {
  if (mounts.length <= limit) return mounts
  return [...mounts]
    .sort((a, b) => {
      const late = past(b) - past(a)
      if (late !== 0) return late
      // Both past a line or neither, so one of them says which it is.
      if (past(a) > 0) return b.usedPercent - a.usedPercent
      const root = Number(b.mountpoint === "/") - Number(a.mountpoint === "/")
      return root || b.total - a.total
    })
    .slice(0, limit)
    .sort((a, b) => a.mountpoint.localeCompare(b.mountpoint))
}

function past(mount: MountStats) {
  return utilisationTone(mount.usedPercent) === "default" ? 0 : 1
}

/**
 * A filesystem's type as it is said: FUSE is how a program serves one, and the
 * program is the name (`fuse.rclone` is rclone).
 */
export function filesystemName(fstype: string) {
  return fstype.startsWith("fuse.") ? fstype.slice("fuse.".length) : fstype
}
