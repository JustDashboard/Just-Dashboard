import type { BackupJob, BackupResource, DbConnection } from "@/lib/types"
import type { ScheduleFields } from "@/components/schedule-builder"
import { plural } from "@/lib/format"
import { encrypts } from "@/components/backups/encryption"
import { cleanPath, excludedUnder, exclusionProblem, within } from "@/components/backups/exclusions"
import {
  backupInputs,
  pickedInputs,
  type BackupInputField,
  type BackupInputs,
  type ResourcePicks,
} from "@/components/backups/resource-picks"

/**
 * A backup job while it is being written: the three answers New backup asks
 * for (what, where, when) and the few settings behind them, as one value.
 *
 * It was some forty separate fields of one dialog. One value is what lets the
 * same answers be asked a screen at a time on the way in (`new-backup`) and
 * read as one column when a job is edited (`edit-backup`), and what lets
 * "is this step answered, and if not why" be a function with a test rather
 * than a `disabled` on a button.
 */
export type JobDraft = {
  name: string
  /** The name was typed, so picking another thing no longer renames the job. */
  named: boolean
  /** What it takes: the things picked from the server, and what was typed. */
  picks: ResourcePicks
  targetKind: BackupJob["targetKind"]
  /**
   * Another job whose destination this one writes to, keys and all. The
   * server copies them; they never pass through the page.
   */
  destinationFrom: number | null
  path: string
  bucket: string
  region: string
  endpoint: string
  prefix: string
  accessKey: string
  secretKey: string
  sftpHost: string
  sftpPort: string
  sftpUser: string
  sftpPath: string
  sftpPassword: string
  sftpKey: string
  sftpPassphrase: string
  forgetHostKey: boolean
  /** The host key a test of this destination was shown, which saving pins. */
  hostKey: string
  rclonePath: string
  rcloneConfig: string
  /** Unset follows the destination until the operator turns it either way. */
  encrypt: boolean | null
  schedule: ScheduleFields
  retention: string
  retentionDays: string
  enabled: boolean
  /** A new job takes its first backup as soon as it is made. */
  runNow: boolean
  recoveryEnabled: boolean
  recoveryImage: string
  recoveryCommand: string
  recoverySchema: string
  expectedOutput: string
  recoveryAutomatic: boolean
}

export const DEFAULT_DIRECTORY = "/var/backups/just-dashboard"

/** What a job starts out as when it is opened for something in particular. */
export type JobPrefill = {
  /** A thing on the server, as the coverage report keys it: `kind:id`. */
  resourceKey?: string
  /** A folder another page sent here to have backed up. */
  source?: string
}

const key = (resource: Pick<BackupResource, "kind" | "id">) => `${resource.kind}:${resource.id}`

export { key as resourceKey }

/**
 * The thing on the server a folder is, when it is exactly the one folder a
 * job for that thing takes (a volume's data folder, a stack's) and no other
 * thing's. A link that
 * names the folder (`?source=`, from a volume's menu or a deployment's
 * storage) then arrives with the thing picked, which brings the containers to
 * hold still and its name, as the coverage list's Back up does.
 */
export function resourceForFolder(
  resources: BackupResource[],
  folder: string,
): BackupResource | undefined {
  if (!folder.trim().startsWith("/")) return undefined
  const wanted = cleanPath(folder.trim())
  const things = pickable(resources).filter(
    (resource) =>
      resource.suggest.sources.length === 1 &&
      (resource.suggest.databaseDumps ?? []).length === 0 &&
      cleanPath(resource.suggest.sources[0]) === wanted,
  )
  // Two things that share the folder leave nothing to choose between: the
  // folder stays the job's own line.
  return things.length === 1 ? things[0] : undefined
}

/**
 * The fields that hold a destination's keys or the recovery check's canary
 * output. They are kept in the page's memory only (`useMemoryState`), never in
 * Web Storage with the rest of the draft: a reload asks for them again.
 */
export const SECRET_FIELDS = [
  "accessKey",
  "secretKey",
  "sftpPassword",
  "sftpKey",
  "sftpPassphrase",
  "rcloneConfig",
  "expectedOutput",
] as const satisfies readonly (keyof JobDraft)[]

export type DraftSecrets = Pick<JobDraft, (typeof SECRET_FIELDS)[number]>
export type StoredDraft = Omit<JobDraft, (typeof SECRET_FIELDS)[number]>

export const NO_SECRETS: DraftSecrets = {
  accessKey: "",
  secretKey: "",
  sftpPassword: "",
  sftpKey: "",
  sftpPassphrase: "",
  rcloneConfig: "",
  expectedOutput: "",
}

/** A draft, or a change to one, as what may be written down and what may not. */
export function splitDraft<T extends Partial<JobDraft>>(
  draft: T,
): { kept: Omit<T, (typeof SECRET_FIELDS)[number]>; secrets: Partial<DraftSecrets> } {
  const kept: Record<string, unknown> = { ...draft }
  const secrets: Partial<DraftSecrets> = {}
  for (const field of SECRET_FIELDS) {
    if (field in kept) {
      if (kept[field] !== undefined) secrets[field] = kept[field] as string
      delete kept[field]
    }
  }
  return { kept: kept as Omit<T, (typeof SECRET_FIELDS)[number]>, secrets }
}

/** The draft whole again, from what was kept and what was held in memory. */
export function joinDraft(kept: StoredDraft, secrets: DraftSecrets): JobDraft {
  return { ...kept, ...NO_SECRETS, ...secrets }
}

export type SecretField = (typeof SECRET_FIELDS)[number]

/**
 * A new backup's draft as the tab keeps it: what it was opened for, the
 * answers without their keys, and the names (never the values) of the keys
 * that were typed, so a reload that lost them can ask for them again rather
 * than save without them.
 */
export type HeldDraft = { from: string; draft: StoredDraft; typed?: SecretField[] }

const isInputs = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  (["sources", "excludes", "sqlitePaths", "pauseContainers", "databaseDumps"] as const).every(
    (field) => {
      const list = (value as Record<string, unknown>)[field]
      return Array.isArray(list) && list.every((item) => typeof item === "string")
    },
  )

const DESTINATION_KEYS: Record<JobDraft["targetKind"], SecretField[]> = {
  local: [],
  s3: ["accessKey", "secretKey"],
  b2: ["accessKey", "secretKey"],
  sftp: ["sftpPassword", "sftpKey", "sftpPassphrase"],
  rclone: ["rcloneConfig"],
}

/** Each key as its field is labelled on Where. */
const KEY_NAMES: Record<SecretField, string> = {
  accessKey: "access key ID",
  secretKey: "secret access key",
  sftpPassword: "password",
  sftpKey: "private key",
  sftpPassphrase: "key passphrase",
  rcloneConfig: "remote configuration",
  expectedOutput: "expected output",
}

/** The fields that may be null, and what they are when they are not. */
const NULLABLE: Partial<Record<string, string>> = { destinationFrom: "number", encrypt: "boolean" }

/**
 * Whether each field of `value` that `blank` has is of the same kind. Only a
 * field that may be null may be: a stored `name: null` would stop the page at
 * its first `.trim()`.
 */
const sameKinds = (value: Record<string, unknown>, blank: object) =>
  Object.entries(blank).every(([field, fallback]) => {
    const kind = NULLABLE[field]
    return kind
      ? value[field] === null || typeof value[field] === kind
      : value[field] !== null && typeof value[field] === typeof fallback
  })

/** Every preset a schedule may name, so a stored one from another page is caught. */
const PRESETS: Record<ScheduleFields["preset"], true> = {
  manual: true,
  hourly: true,
  daily: true,
  weekly: true,
  monthly: true,
  custom: true,
}

/**
 * A held draft read back from the tab's storage, or null when it is not one
 * this page can use. A draft an older shape of the page wrote starts again
 * rather than crashing the page; a field added since takes its default from
 * `blank`.
 */
export function readHeldDraft(value: unknown, blank: StoredDraft): HeldDraft | null {
  if (typeof value !== "object" || value === null) return null
  const held = value as Record<string, unknown>
  if (typeof held.from !== "string") return null
  if (typeof held.draft !== "object" || held.draft === null) return null
  const stored = held.draft as Record<string, unknown>
  const schedule = { ...blank.schedule, ...(stored.schedule as object) }
  const draft = { ...blank, ...stored, schedule } as Record<string, unknown>
  for (const field of SECRET_FIELDS) delete draft[field]
  if (!sameKinds(draft, blank) || !sameKinds(schedule, blank.schedule)) return null
  // A kind or preset this page does not offer (a later page's, say) would
  // read as nothing on every step, or stop `lostKeys` at its lookup.
  if (!Object.hasOwn(DESTINATION_KEYS, draft.targetKind as string)) return null
  if (!Object.hasOwn(PRESETS, schedule.preset)) return null
  const picks = draft.picks as ResourcePicks
  if (
    typeof picks.picks !== "object" ||
    picks.picks === null ||
    !isInputs(picks.manual) ||
    !Object.values(picks.picks).every(isInputs)
  )
    return null
  const typed = Array.isArray(held.typed)
    ? SECRET_FIELDS.filter((field) => (held.typed as unknown[]).includes(field))
    : []
  return { from: held.from, draft: draft as StoredDraft, typed }
}

/** The keys typed into a draft once a change has been made to it. */
export function typedAfter(
  typed: readonly SecretField[] | undefined,
  secrets: Partial<DraftSecrets>,
): SecretField[] {
  return SECRET_FIELDS.filter((field) =>
    field in secrets ? Boolean(secrets[field]) : (typed ?? []).includes(field),
  )
}

/**
 * What a reload took that the draft still needs, said on the step it is
 * typed on. Keys live in the page's memory only, so a reload empties them;
 * without this, an S3 bucket on Amazon (which may sign in as the server's
 * role) would be saved without the keys that were typed for it.
 */
export function lostKeys(
  draft: JobDraft,
  typed: readonly SecretField[] | undefined,
): { where: string | null; when: string | null } {
  const lost = (field: SecretField) => (typed ?? []).includes(field) && !draft[field]
  // Every key that was typed is wanted back, so the ask names exactly those
  // still empty: one typed again is not asked for twice, and an "or" would
  // offer a choice the step does not take.
  const missing = DESTINATION_KEYS[draft.targetKind].filter(lost)
  const names = missing.map((field) => `the ${KEY_NAMES[field]}`)
  const ask =
    draft.targetKind === "rclone"
      ? "Paste the remote's configuration again."
      : `Type ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]} again.`
  return {
    where:
      !draft.destinationFrom && missing.length > 0
        ? `Keys are not kept through a reload. ${ask}`
        : null,
    when:
      draft.recoveryEnabled && lost("expectedOutput")
        ? "The expected output is not kept through a reload. Type it again."
        : null,
  }
}

/**
 * Where an edit's draft is held for the tab. Forgetting it forgets by prefix,
 * so the key ends after the id: job 1's must not also be job 12's.
 */
export const editDraftKey = (jobId: string | number) => `backups.edit.${jobId}.draft`

/** A volume kept where no backup here reaches has nothing to put in a job. */
export function pickable(resources: BackupResource[]): BackupResource[] {
  return resources.filter((resource) => !resource.elsewhere)
}

const EMPTY: BackupInputs = backupInputs({})

/**
 * A saved job's inputs as picks: a thing on the server counts as picked when
 * the job already takes every path and every dump that thing would bring, and
 * then owns those lines, so unpicking it takes them back out. What no thing
 * accounts for stays as typed.
 */
export function adoptPicks(inputs: BackupInputs, resources: BackupResource[]): ResourcePicks {
  const picks: Record<string, BackupInputs> = {}
  const owned: Record<BackupInputField, Set<string>> = {
    sources: new Set(),
    excludes: new Set(),
    sqlitePaths: new Set(),
    pauseContainers: new Set(),
    databaseDumps: new Set(),
  }
  for (const resource of pickable(resources)) {
    const suggestion = backupInputs(resource.suggest)
    const core: [BackupInputField, string][] = [
      ...suggestion.sources.map((v): [BackupInputField, string] => ["sources", v]),
      ...suggestion.databaseDumps.map((v): [BackupInputField, string] => ["databaseDumps", v]),
    ]
    if (core.length === 0) continue
    if (!core.every(([field, value]) => inputs[field].includes(value))) continue
    const pick = backupInputs({})
    for (const field of Object.keys(owned) as BackupInputField[]) {
      pick[field] = suggestion[field].filter((value) => inputs[field].includes(value))
      for (const value of pick[field]) owned[field].add(value)
    }
    picks[key(resource)] = pick
  }
  const manual = backupInputs({})
  for (const field of Object.keys(owned) as BackupInputField[]) {
    manual[field] = inputs[field].filter((value) => !owned[field].has(value))
  }
  return { manual, picks }
}

/** A new job's first answers, or a saved job's as they stand. */
export function startDraft({
  job,
  prefill,
  resources,
  schedule,
}: {
  job?: BackupJob
  prefill?: JobPrefill
  resources: BackupResource[]
  /** The schedule in the builder's fields: `scheduleFields(job?.schedule ?? "0 3 * * *")`. */
  schedule: ScheduleFields
}): JobDraft {
  const target = job?.target
  let picks: ResourcePicks = { manual: backupInputs({}), picks: {} }
  let name = job?.name ?? ""
  if (job) {
    picks = adoptPicks(
      backupInputs({
        sources: job.sources,
        excludes: job.excludes,
        sqlitePaths: job.sqlitePaths,
        databaseDumps: job.databaseDumps,
        pauseContainers: job.pauseContainers,
      }),
      resources,
    )
  } else if (prefill?.resourceKey) {
    const resource = pickable(resources).find((item) => key(item) === prefill.resourceKey)
    if (resource) picks = { ...picks, picks: { [key(resource)]: backupInputs(resource.suggest) } }
  } else if (prefill?.source) {
    picks = { ...picks, manual: { ...EMPTY, sources: [prefill.source] } }
  }
  if (!job) name = suggestedName(picks, resources)
  return {
    name,
    named: Boolean(job),
    picks,
    targetKind: job?.targetKind ?? "local",
    destinationFrom: null,
    path: job?.targetKind === "local" ? (target?.path ?? DEFAULT_DIRECTORY) : DEFAULT_DIRECTORY,
    bucket: target?.bucket ?? "",
    region: target?.region ?? "",
    endpoint: target?.endpoint ?? "",
    prefix: target?.prefix ?? "",
    accessKey: "",
    secretKey: "",
    sftpHost: target?.host ?? "",
    sftpPort: String(target?.port ?? 22),
    sftpUser: target?.username ?? "",
    sftpPath: job?.targetKind === "sftp" ? (target?.path ?? "") : "backups",
    sftpPassword: "",
    sftpKey: "",
    sftpPassphrase: "",
    forgetHostKey: false,
    hostKey: "",
    rclonePath: job?.targetKind === "rclone" ? (target?.path ?? "") : "",
    rcloneConfig: "",
    encrypt: job?.encrypt ?? null,
    schedule,
    retention: String(job?.retention ?? 7),
    retentionDays: String(job?.retentionDays ?? 0),
    enabled: job?.enabled ?? true,
    runNow: !job,
    recoveryEnabled: Boolean(job?.recovery),
    recoveryImage: job?.recovery?.image ?? "",
    recoveryCommand: (job?.recovery?.command ?? []).join("\n"),
    recoverySchema: job?.recovery?.schemaVersion ?? "",
    expectedOutput: "",
    recoveryAutomatic: job?.recovery?.automatic ?? false,
  }
}

/** The last part of a path, as a folder is called. */
function folderName(path: string) {
  // By index: an anchored `\/+$` goes back over a long run of slashes
  // inside the path at every start in it.
  let end = path.length
  while (end > 0 && path[end - 1] === "/") end--
  return path.slice(0, end).split("/").pop() || path
}

/**
 * What a job is called until somebody names it: the thing it covers, as the
 * coverage report would name a job for it, and how many more it takes.
 */
export function suggestedName(picks: ResourcePicks, resources: BackupResource[]): string {
  const names = Object.keys(picks.picks).map(
    (picked) => resources.find((resource) => key(resource) === picked)?.suggest.name ?? picked,
  )
  names.push(...picks.manual.sources.map((path) => `Folder ${folderName(path)}`))
  if (names.length === 0) return ""
  if (names.length === 1) return names[0]
  return `${names[0]} and ${names.length - 1} more`
}

/** A change to what the job takes, which renames it while nobody has. */
export function withPicks(
  draft: JobDraft,
  picks: ResourcePicks,
  resources: BackupResource[],
): JobDraft {
  return { ...draft, picks, name: draft.named ? draft.name : suggestedName(picks, resources) }
}

/** A folder typed by hand, added once. */
export function addFolder(picks: ResourcePicks, path: string): ResourcePicks {
  const folder = path.trim()
  if (!folder || pickedInputs(picks).sources.includes(folder)) return picks
  return { ...picks, manual: { ...picks.manual, sources: [...picks.manual.sources, folder] } }
}

/** A typed line taken back out of one of the job's lists. */
export function removeManual(
  picks: ResourcePicks,
  field: BackupInputField,
  value: string,
): ResourcePicks {
  return {
    ...picks,
    manual: { ...picks.manual, [field]: picks.manual[field].filter((item) => item !== value) },
  }
}

/** Whether a folder is one a person can type: absolute, as every source is. */
export function folderProblem(path: string): string | null {
  const folder = path.trim()
  if (!folder) return null
  if (!folder.startsWith("/")) return "A folder is named from the root, starting with /."
  return null
}

/** A job that keeps the credentials it was saved with unless new ones are typed. */
export function keepsCredentials(draft: JobDraft, opened: BackupJob | undefined): boolean {
  return Boolean(opened?.hasCredentials) && opened?.targetKind === draft.targetKind
}

/** Why the first step is not answered yet, in words, or null when it is. */
export function whatProblem(draft: JobDraft): string | null {
  const inputs = pickedInputs(draft.picks)
  if (inputs.sources.length === 0 && inputs.databaseDumps.length === 0)
    return "Pick something to back up, or add a folder."
  // What the server refuses when the job is saved, said on the screen the
  // line is typed on rather than two screens later.
  const exclusion = exclusionProblem(inputs.excludes, inputs.sources)
  if (exclusion) return exclusion
  const file = inputs.sqlitePaths.find((line) => !line.startsWith("/"))
  if (file) return `A SQLite file is named from the root, starting with /: ${file} is not.`
  return null
}

/**
 * A folder on this server that is inside what the backup takes: each backup
 * would hold the ones before it. The server allows it when a pattern leaves
 * the folder out, read as the run reads one (`excludedUnder`), so a bare name
 * of the folder or of one on its way counts and a `*.log` does not.
 */
function insideSource(draft: JobDraft): string | null {
  const inputs = pickedInputs(draft.picks)
  const folder = cleanPath(draft.path.trim())
  const holder = inputs.sources.find(
    (source) => within(source, folder) && !excludedUnder(source, folder, inputs.excludes),
  )
  return holder
    ? `That folder is inside ${cleanPath(holder)}, which this backup takes. Choose one outside it, or leave it out under Options.`
    : null
}

/** Why the destination is not answered yet, or null when it is. */
export function whereProblem(draft: JobDraft, opened: BackupJob | undefined): string | null {
  if (opened?.peer) return null
  if (draft.destinationFrom) return null
  const kept = keepsCredentials(draft, opened)
  switch (draft.targetKind) {
    case "local":
      if (!draft.path.trim()) return "Name the folder the backups are kept in."
      if (!draft.path.trim().startsWith("/"))
        return "The folder is named from the root, starting with /."
      return insideSource(draft)
    case "s3":
    case "b2":
      if (!draft.bucket.trim()) return "Name the bucket."
      if (draft.targetKind === "b2" && !draft.endpoint.trim())
        return "Backblaze B2 needs the endpoint from the bucket's details page."
      if (Boolean(draft.accessKey.trim()) !== Boolean(draft.secretKey))
        return "An access key and its secret go together."
      // Amazon's own S3 may sign in as the server's role. Backblaze, and any
      // service behind an endpoint, has nothing to fall back on.
      if (!kept && !draft.accessKey.trim() && draft.targetKind === "b2")
        return "Backblaze B2 needs an access key and its secret."
      if (!kept && !draft.accessKey.trim() && draft.endpoint.trim())
        return "This storage service needs an access key and its secret."
      return null
    case "sftp": {
      if (!draft.sftpHost.trim()) return "Name the server."
      const port = Number(draft.sftpPort || "22")
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        return "The port is a number from 1 to 65535."
      if (!draft.sftpUser.trim()) return "Name the account to sign in as."
      if (!draft.sftpPath.trim()) return "Name the folder on the server."
      if (!kept && !draft.sftpPassword && !draft.sftpKey.trim())
        return "Give a password or a private key."
      return null
    }
    case "rclone":
      if (!kept && !draft.rcloneConfig.trim()) return "Paste the remote's configuration."
      return null
  }
}

/**
 * A count as it is typed. An emptied field is not a zero: zero keeps every
 * backup for ever, which is too much to read into a box somebody cleared.
 */
const wholeNumber = (value: string) => /^\d+$/.test(value.trim())

/** Why the last step is not answered yet, or null when it is. */
export function whenProblem(
  draft: JobDraft,
  scheduleValid: boolean,
  opened?: BackupJob,
): string | null {
  if (!scheduleValid) return "Fix the schedule."
  if (!wholeNumber(draft.retention)) return "Say how many backups to keep. 0 keeps every one."
  if (!wholeNumber(draft.retentionDays))
    return "Say how many days to keep them. 0 keeps by count alone."
  if (!draft.name.trim()) return "Give the backup a name."
  if (draft.recoveryEnabled) {
    if (!draft.recoveryImage.trim()) return "The recovery check needs its image."
    if (!draft.recoveryCommand.trim()) return "The recovery check needs its command."
    if (!draft.recoverySchema.trim()) return "The recovery check needs the schema version."
    // A saved check keeps its fingerprint; a new one has none to keep.
    if (!opened?.recovery && !draft.expectedOutput.trim())
      return "The recovery check needs the output it prints when the data is good."
  }
  return null
}

/**
 * A name another of this server's jobs already has, said before the save the
 * server would refuse for it. An imported job and a partner's copy are named
 * by where they came from and are not counted, as the server does not.
 */
export function nameTaken(name: string, jobs: BackupJob[], self?: number): string | null {
  const wanted = name.trim().toLowerCase()
  if (!wanted) return null
  const taken = jobs.some(
    (job) =>
      job.id !== self && !job.imported && !job.peer && job.name.trim().toLowerCase() === wanted,
  )
  return taken ? `A backup called ${name.trim()} already exists.` : null
}

/** The first thing standing between the draft and a save, with the step it is on. */
export function draftProblem(
  draft: JobDraft,
  opened: BackupJob | undefined,
  scheduleValid: boolean,
): { step: "what" | "where" | "when"; why: string } | null {
  const what = whatProblem(draft)
  if (what) return { step: "what", why: what }
  const where = whereProblem(draft, opened)
  if (where) return { step: "where", why: where }
  const when = whenProblem(draft, scheduleValid, opened)
  if (when) return { step: "when", why: when }
  return null
}

const lines = (value: string) => value.split("\n").filter((line) => line.length > 0)

/** The destination as the API takes one: the place, without its keys. */
export function draftTarget(draft: JobDraft): BackupJob["target"] {
  switch (draft.targetKind) {
    case "local":
      return { path: draft.path.trim() }
    case "sftp":
      return {
        host: draft.sftpHost.trim(),
        port: Number(draft.sftpPort) || 22,
        username: draft.sftpUser.trim(),
        path: draft.sftpPath.trim(),
        ...(draft.hostKey && !draft.forgetHostKey ? { hostKey: draft.hostKey } : {}),
      }
    case "rclone":
      return { path: draft.rclonePath.trim() }
    default:
      return {
        bucket: draft.bucket.trim(),
        region: draft.region.trim(),
        endpoint: draft.endpoint.trim(),
        prefix: draft.prefix.trim(),
      }
  }
}

/** The keys typed for the destination, or nothing, which keeps the saved ones. */
export function draftSecrets(draft: JobDraft) {
  switch (draft.targetKind) {
    case "local":
      return undefined
    case "sftp":
      return draft.sftpPassword || draft.sftpKey.trim()
        ? {
            password: draft.sftpPassword,
            privateKey: draft.sftpKey.trim(),
            passphrase: draft.sftpPassphrase,
          }
        : undefined
    case "rclone":
      return draft.rcloneConfig.trim() ? { rcloneConfig: draft.rcloneConfig.trim() } : undefined
    default:
      return draft.accessKey.trim() || draft.secretKey
        ? { accessKeyId: draft.accessKey.trim(), secretAccessKey: draft.secretKey }
        : undefined
  }
}

/**
 * What the draft sends to be saved. `opened` is the job as it was when the
 * edit began: the recovery check's limits and its saved fingerprint are kept
 * from it, since the form shows neither as a field.
 */
export function draftBody(draft: JobDraft, expression: string, opened?: BackupJob) {
  const inputs = pickedInputs(draft.picks)
  const partner = Boolean(opened?.peer)
  return {
    name: draft.name.trim(),
    sources: inputs.sources,
    excludes: inputs.excludes,
    targetKind: draft.targetKind,
    target: partner && opened ? opened.target : draftTarget(draft),
    destinationFrom: !partner && draft.destinationFrom ? draft.destinationFrom : undefined,
    forgetHostKey: draft.targetKind === "sftp" && draft.forgetHostKey ? true : undefined,
    schedule: expression,
    retention: Math.max(0, Math.floor(Number(draft.retention) || 0)),
    retentionDays: Math.max(0, Math.floor(Number(draft.retentionDays) || 0)),
    enabled: draft.enabled,
    sqlitePaths: inputs.sqlitePaths,
    databaseDumps: inputs.databaseDumps.map(Number).sort((a, b) => a - b),
    pauseContainers: inputs.pauseContainers,
    encrypt: partner ? true : encrypts(draft.encrypt, draft.targetKind),
    recovery: draft.recoveryEnabled
      ? {
          image: draft.recoveryImage.trim(),
          command: lines(draft.recoveryCommand),
          schemaVersion: draft.recoverySchema.trim(),
          expectedOutputDigest: opened?.recovery?.expectedOutputDigest ?? "",
          timeoutSeconds: opened?.recovery?.timeoutSeconds ?? 60,
          maxBytes: opened?.recovery?.maxBytes ?? 16 * 1024 ** 3,
          automatic: draft.recoveryAutomatic,
        }
      : null,
    expectedRecoveryOutput: draft.expectedOutput.trim() || undefined,
    // Omitted when blank so editing a schedule does not wipe stored keys.
    secrets: partner || draft.destinationFrom ? undefined : draftSecrets(draft),
  }
}

export type JobBody = ReturnType<typeof draftBody>

/** Where the copies go, in a line: the place as its job's card will say it. */
export function placeLabel(draft: JobDraft, sameAs?: string): string {
  if (sameAs) return `The same place as ${sameAs}`
  switch (draft.targetKind) {
    case "local":
      return draft.path.trim()
    case "s3":
      return `S3 · ${draft.bucket.trim()}`
    case "b2":
      return `Backblaze B2 · ${draft.bucket.trim()}`
    case "sftp":
      return `SFTP · ${draft.sftpUser.trim()}@${draft.sftpHost.trim()}:${draft.sftpPath.trim()}`
    case "rclone":
      return `Cloud drive · ${draft.rclonePath.trim() || "/"}`
  }
}

/** What the options fold holds, said while it is shut. */
export function optionsFacts(inputs: BackupInputs): string {
  const parts: string[] = []
  if (inputs.excludes.length > 0)
    parts.push(`leaves out ${plural(inputs.excludes.length, "pattern")}`)
  if (inputs.sqlitePaths.length > 0)
    parts.push(`snapshots ${plural(inputs.sqlitePaths.length, "SQLite file")}`)
  if (inputs.pauseContainers.length > 0)
    parts.push(`pauses ${plural(inputs.pauseContainers.length, "container")}`)
  return parts.length > 0 ? parts.join(" · ") : "nothing left out, nothing paused"
}

/** A dump the report does not offer, said by why it cannot run. */
export function dumpLeftLabel(id: string, connections: DbConnection[]): string {
  const saved = connections.find((connection) => String(connection.id) === id)
  return saved
    ? `A dump of ${saved.name}, which names no database to dump`
    : `A dump of connection ${id}, which is no longer saved`
}
