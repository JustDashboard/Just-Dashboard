import type {
  BackupJob,
  BackupKeptPeer,
  BackupResourceKind,
  VolumeKeptElsewhere,
} from "@/lib/types"
import { describeCron } from "@/lib/cron"
import { plural } from "@/lib/format"

/** Two folders in one bucket are separate destinations when editing or importing. */
export function bucketPlace(target: BackupJob["target"]): string {
  const bucket = target.bucket ?? ""
  const folder = (target.prefix ?? "").replace(/^\/+|\/+$/g, "")
  return folder ? `${bucket}/${folder}` : bucket
}

/** The row names the bucket. Storage and the saved settings also name its folder. */
export function targetLabel(job: BackupJob, { includePrefix = false } = {}): string {
  if (job.peer) return `Backup partner · ${keeperName(job)}`
  switch (job.targetKind) {
    case "s3":
    case "b2": {
      const service = job.targetKind === "s3" ? "S3" : "Backblaze B2"
      return `${service} · ${includePrefix ? bucketPlace(job.target) : (job.target.bucket ?? "")}`
    }
    case "sftp":
      return `SFTP · ${sftpPlace(job)}`
    case "rclone":
      return `${rcloneService(job.target.remoteType)} · ${job.target.path || "/"}`
    default:
      return job.target.path ?? "Local directory"
  }
}

/**
 * The server a partner job writes to: the name Just Hub gave it when the two
 * were paired, or its server id when the hub named none.
 */
export function keeperName(job: Pick<BackupJob, "peer" | "peerName">): string {
  return job.peerName || job.peer || ""
}

/** A partner job, said as what it is. */
export function partnerSentence(job: Pick<BackupJob, "peer" | "peerName" | "sourceJobId">): string {
  const copy = job.sourceJobId ? `A copy of job ${job.sourceJobId}, kept` : "Kept"
  return `${copy} on ${keeperName(job)}, a backup partner paired in Just Hub.`
}

/**
 * What a partner keeps here, as its row says it: how much, and when it last
 * wrote. Before the folder has been read it says nothing rather than zero.
 */
export function keptReading(
  peer: Pick<BackupKeptPeer, "known" | "bytes" | "files" | "lastWriteAt" | "partial">,
  size: (n: number) => string,
  ago: (iso: string) => string,
): string {
  if (!peer.known) return ""
  if (peer.files === 0 && !peer.partial) return "nothing written yet"
  // A folder too big to count in one pass is counted up to a bound.
  const amount = `${peer.partial ? "at least " : ""}${size(peer.bytes)} in ${plural(peer.files, "file")}`
  return peer.lastWriteAt ? `${amount} · last written ${ago(peer.lastWriteAt)}` : amount
}

/** An SFTP destination the way scp and sftp write one: user@host:path, the port only when not 22. */
export function sftpPlace(job: Pick<BackupJob, "target">): string {
  const { host = "", port, username = "", path = "" } = job.target
  const server = host.includes(":") ? `[${host}]` : host
  return `${username}@${server}${port && port !== 22 ? `:${port}` : ""}:${path}`
}

/** The storage services rclone remotes name, in their own words. */
const RCLONE_SERVICES: Record<string, string> = {
  azureblob: "Azure Blob Storage",
  azurefiles: "Azure Files",
  b2: "Backblaze B2",
  box: "Box",
  drive: "Google Drive",
  dropbox: "Dropbox",
  ftp: "FTP",
  gcs: "Google Cloud Storage",
  "google cloud storage": "Google Cloud Storage",
  hidrive: "HiDrive",
  jottacloud: "Jottacloud",
  koofr: "Koofr",
  mega: "MEGA",
  onedrive: "OneDrive",
  pcloud: "pCloud",
  protondrive: "Proton Drive",
  s3: "S3",
  seafile: "Seafile",
  sftp: "SFTP",
  smb: "SMB share",
  storj: "Storj",
  swift: "OpenStack Swift",
  webdav: "WebDAV",
  yandex: "Yandex Disk",
  zoho: "Zoho WorkDrive",
}

export function rcloneService(remoteType: string | undefined): string {
  if (!remoteType) return "rclone remote"
  return RCLONE_SERVICES[remoteType] ?? `rclone ${remoteType}`
}

// The backend reports the remote's exact type from its saved configuration.
// Protocols such as S3 and WebDAV can belong to many providers.
export function rcloneProduct(remoteType: string | undefined) {
  if (remoteType === "azureblob" || remoteType === "azurefiles") return "azure"
  if (remoteType === "b2") return "backblaze"
  if (remoteType === "gcs" || remoteType === "google cloud storage") return "google-cloud"
  return undefined
}

/** The schedule as a sentence, or the word for a job that only runs by hand. */
export function scheduleLabel(schedule: string): string {
  if (!schedule.trim()) return "Manual only"
  return describeCron(schedule)
}

/** What a job captures, in one line under its name. */
export function contentsLabel(job: BackupJob): string {
  // A job that only dumps databases has no paths, and "0 paths" led its line.
  const parts = job.sources.length > 0 ? [plural(job.sources.length, "path")] : []
  if (job.databaseDumps?.length) parts.push(plural(job.databaseDumps.length, "database dump"))
  if (job.sqlitePaths?.length) parts.push(plural(job.sqlitePaths.length, "SQLite snapshot"))
  if (job.pauseContainers?.length)
    parts.push(`pauses ${plural(job.pauseContainers.length, "container")}`)
  return parts.join(" · ")
}

export function retentionLabel(job: Pick<BackupJob, "retention" | "retentionDays">): string {
  const parts: string[] = []
  if (job.retention > 0) parts.push(`last ${plural(job.retention, "archive")}`)
  if (job.retentionDays > 0) parts.push(`${plural(job.retentionDays, "day")}`)
  return parts.length ? `Keeps ${parts.join(" and ")}` : "Keeps everything"
}

export const RESOURCE_KIND_LABEL: Record<BackupResourceKind, string> = {
  dashboard: "Dashboard",
  proxy: "Proxy",
  volume: "Docker volume",
  stack: "Compose stack",
  deployment: "Deployment",
  repository: "Repository",
  database: "Database",
}

/** A kind as a group of things is named: a group of coverage rows, a filter chip. */
export const RESOURCE_KIND_GROUP: Record<BackupResourceKind, string> = {
  dashboard: "Dashboard",
  proxy: "Proxy",
  volume: "Docker volumes",
  stack: "Compose stacks",
  deployment: "Deployments",
  repository: "Repositories",
  database: "Databases",
}

/**
 * The order the kinds are read in: the dashboard's own data, then what holds
 * state an application cannot rebuild, then what can be checked out again,
 * then configuration.
 */
export const RESOURCE_KIND_ORDER: BackupResourceKind[] = [
  "dashboard",
  "database",
  "volume",
  "stack",
  "deployment",
  "repository",
  "proxy",
]

/** The lines of a textarea, trimmed and without blanks. */
export function lines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * Why a job made for a volume does not count, for the hover of its backup
 * word: it takes the volume's mountpoint (what Back up… took before it read
 * where the files are), an empty folder whenever no container uses it. The
 * job is called a backup by name, because the name Back up… gives it starts
 * with "Volume" and would read as the volume itself.
 */
export function emptyMountpointWhy(jobs: string[] | undefined): string | undefined {
  if (!jobs?.length) return undefined
  const names =
    jobs.length === 1
      ? `The backup ${jobs[0]} takes`
      : `The backups ${jobs.slice(0, -1).join(", ")} and ${jobs[jobs.length - 1]} take`
  return `${names} its mountpoint, an empty folder while no container uses it.`
}

/** A hover's reasons as one title, or none when there are none. */
export function whyTitle(...reasons: (string | undefined)[]): string | undefined {
  return reasons.filter(Boolean).join(" ") || undefined
}

/**
 * What the backups say of a volume whose files no folder on this server holds
 * at every moment, and why on hover. Its mountpoint is an empty folder
 * whenever no container uses it, so a backup here would take nothing and
 * report success: none is offered, and it is not counted as not backed up.
 * The Volumes list, a volume's page and the Backups coverage say the same.
 */
export const KEPT_ELSEWHERE: Record<VolumeKeptElsewhere, { word: string; why: string }> = {
  share: {
    word: "not backed up here",
    why: "Its files are on a network share and on this server only while a container uses the volume, so a backup here would take an empty folder. Back the share up where it is kept.",
  },
  mount: {
    word: "not backed up here",
    why: "Its files are on the filesystem the volume mounts and on this server only while a container uses it, so a backup here would take an empty folder. Back that up where it is kept.",
  },
  driver: {
    word: "not backed up here",
    why: "Its driver keeps its files, not a folder on this server, so a backup here would take nothing. Back them up where the driver keeps them.",
  },
  memory: {
    word: "nothing to back up",
    why: "A tmpfs volume is memory: its files go when the last container using it stops.",
  },
}
