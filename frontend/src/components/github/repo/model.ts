import { ApiError } from "@/lib/api"
import { ago, plural } from "@/lib/format"
import type {
  GitHubAbilities,
  GitHubAbility,
  GitHubBranch,
  GitHubCollaboratorRole,
  GitHubInstallation,
  GitHubInvitation,
  GitHubRepositoryDetail,
  GitHubRepositorySettings,
  GitHubRepositoryUpdate,
  GitHubRole,
  GitHubRun,
  GitHubWorkflow,
  GitHubWorkflowInput,
} from "@/lib/github-types"

/**
 * The repository page's pure logic: what its views are, what a settings
 * draft sends, what a run's state is called, and how a failed read is told
 * apart. Kept out of the components so `bun test` reaches it.
 */

/**
 * The views the strip draws, in its order. Branches and Commits were two
 * views until 0.9.22 and are one workbench now (the branches beside the
 * history of the one picked), and Collaborators became Access, where who
 * else reaches the repository sits beside what you may do there.
 */
export const REPO_TABS = [
  "overview",
  "commits",
  "pulls",
  "issues",
  "actions",
  "access",
  "settings",
] as const
export type RepoTab = (typeof REPO_TABS)[number]

/** The views an address may still name from before 0.9.22, and where each went. */
export const REPO_TAB_MOVED = { branches: "commits", collaborators: "access" } as const
type MovedTab = keyof typeof REPO_TAB_MOVED

/** Every `?tab=` the page takes: its views and the old names it maps onto them. */
export const REPO_TAB_ADDRESSES = [
  ...REPO_TABS,
  ...(Object.keys(REPO_TAB_MOVED) as MovedTab[]),
] as const
export type RepoTabAddress = (typeof REPO_TAB_ADDRESSES)[number]

/** The view an address lands on. */
export function repoTabOf(address: RepoTabAddress): RepoTab {
  return (REPO_TAB_MOVED as Record<string, RepoTab>)[address] ?? (address as RepoTab)
}

/** The view each place in the address belongs to (`?pull=` is a pull request read). */
const PLACE_VIEW: readonly (readonly [string, RepoTab])[] = [
  ["pull", "pulls"],
  ["issue", "issues"],
  ["workflow", "actions"],
  ["branch", "commits"],
]

/**
 * The view the page shows for its address: `asked` is the address's `?tab=`,
 * `address` the view `useDetailTab` chose, `moved` whether the address has
 * changed since the page was arrived at, and `places` the address's other
 * parameters. An address naming a place but no view (`?pull=42`) opens the
 * view the place is in. Otherwise a bare address opens on the view last left
 * when the reader arrives; once they have moved about the page it is the
 * Overview's own address, so Back from a pull request the Overview opened,
 * after a look at Issues, returns to the Overview rather than to the view
 * last pressed. The page writes the view it opened on into the address
 * (`repo-page.tsx`), so the bare address it leaves in the history is only
 * ever the Overview's.
 */
export function repoTabShown(
  asked: string | null,
  address: RepoTabAddress,
  moved: boolean,
  places?: { has: (name: string) => boolean },
): RepoTab {
  if (asked !== null) return repoTabOf(address)
  const place = places && PLACE_VIEW.find(([name]) => places.has(name))
  if (place) return place[1]
  return moved ? "overview" : repoTabOf(address)
}

export const REPO_TAB_LABEL: Record<RepoTab, string> = {
  overview: "Overview",
  commits: "Commits",
  pulls: "Pull requests",
  issues: "Issues",
  actions: "Actions",
  access: "Access",
  settings: "Settings",
}

/**
 * Which views are read in the page's gutter and which are workbenches held
 * to the window, running to the sheet's edges (`recipes/workbench.md`).
 */
export const REPO_WORKBENCH: Record<RepoTab, boolean> = {
  overview: false,
  commits: true,
  pulls: true,
  issues: true,
  actions: true,
  access: false,
  settings: false,
}

/**
 * The widest a workbench's list may be drawn beside the one read: its own
 * bound, and never so wide that the reading pane has less than `detailMin`
 * of the row the two share (`row`, 0 until it is measured). A width dragged
 * on a wide screen gives way on a narrow one with the sidebar open, rather
 * than crushing the reading pane's head off its verbs.
 */
export function listSideMost(
  row: number,
  side: { min: number; max: number },
  detailMin: number,
): number {
  if (row <= 0) return side.max
  return Math.max(side.min, Math.min(side.max, row - detailMin))
}

/** The width the list is drawn at: the one asked for, inside `listSideMost`. */
export function listSideWidth(
  want: number,
  row: number,
  side: { min: number; max: number },
  detailMin: number,
): number {
  return Math.max(side.min, Math.min(listSideMost(row, side, detailMin), want))
}

/** The reason an ability is false, or undefined when it is not. */
export function reasonFor(can: GitHubAbilities, ability: GitHubAbility): string | undefined {
  if (can[ability]) return undefined
  return can.reasons?.[ability] ?? "GitHub does not allow this here."
}

const ABILITY_WORDS: Record<GitHubAbility, string> = {
  administer: "Change settings, visibility and collaborators",
  delete: "Delete the repository",
  push: "Create and delete branches",
  merge: "Merge pull requests",
  pulls: "Close and reopen pull requests",
  issues: "Label, close and reopen issues",
  createIssues: "Open issues",
  actions: "Run, re-run and cancel workflows",
}

/** Every ability in words, the ones you have first. */
export function abilityList(
  can: GitHubAbilities,
): { key: GitHubAbility; words: string; allowed: boolean; reason?: string }[] {
  const keys = Object.keys(ABILITY_WORDS) as GitHubAbility[]
  return keys
    .map((key) => ({
      key,
      words: ABILITY_WORDS[key],
      allowed: can[key],
      reason: reasonFor(can, key),
    }))
    .sort((a, b) => Number(b.allowed) - Number(a.allowed))
}

/** Each ability as the few words a sentence of them takes: "You can merge, …". */
const ABILITY_SHORT: Record<GitHubAbility, string> = {
  administer: "change settings",
  delete: "delete it",
  push: "push branches",
  merge: "merge",
  pulls: "close pull requests",
  issues: "label issues",
  createIssues: "open issues",
  actions: "run workflows",
}

/**
 * Why an archived repository holds a change: the backend's own sentence
 * (`refuseArchived`), so a held control and a refused request say the same.
 * GitHub refuses the settings, the visibility and the people of an archived
 * repository too ("you cannot add or remove collaborators"); only unarchiving
 * and deleting it stay.
 */
export function archivedReason(fullName: string): string {
  return `${fullName} is archived, so it is read-only until it is unarchived.`
}

/** GitHub changes a fork's visibility only with its parent's ("not … by itself"). */
export const FORK_VISIBILITY_REASON = "GitHub does not change a fork's visibility on its own."

/** The Delete route refuses a session Just Hub opened (`httpx.RefuseHubSession`). */
export const HUB_DELETE_REASON =
  "Sign in on this server itself to delete a repository; a session opened through Just Hub cannot."

/** The dashboard account's own reasons, which hold an act before GitHub's do. */
export type DashboardReasons = {
  /** No `service.control`: no change at all. */
  controlReason?: string
  /** No `destructive`: no destructive act. */
  destructiveReason?: string
}

/**
 * Why each act that changes what the repository is may not be taken, or
 * undefined where it may: the dashboard account's rights first, then the
 * repository's ability with GitHub's reason, then what GitHub refuses that
 * the abilities do not say (an archived repository's visibility, a fork's).
 * The identity line's `⋯` and the Settings danger zone both read these, so
 * both hold an act for the same reason the backend refuses it with.
 */
export function repoActReasons(
  repo: Pick<GitHubRepositoryDetail, "can" | "archived" | "fork" | "fullName">,
  { controlReason, destructiveReason, hub = false }: DashboardReasons & { hub?: boolean } = {},
): { archive?: string; visibility?: string; remove?: string } {
  return {
    archive: controlReason ?? reasonFor(repo.can, "administer"),
    visibility:
      controlReason ??
      destructiveReason ??
      reasonFor(repo.can, "administer") ??
      (repo.archived ? archivedReason(repo.fullName) : undefined) ??
      (repo.fork ? FORK_VISIBILITY_REASON : undefined),
    remove:
      controlReason ??
      destructiveReason ??
      (hub ? HUB_DELETE_REASON : undefined) ??
      reasonFor(repo.can, "delete"),
  }
}

/**
 * Why the repository's people may not be changed from here, or undefined:
 * inviting and a role (`destructive` false), removing someone and cancelling
 * an invitation (`destructive` true). An archived repository holds them all,
 * as GitHub does.
 */
export function peopleReason(
  repo: Pick<GitHubRepositoryDetail, "can" | "archived" | "fullName">,
  { controlReason, destructiveReason }: DashboardReasons = {},
  { destructive = false }: { destructive?: boolean } = {},
): string | undefined {
  return (
    controlReason ??
    (destructive ? destructiveReason : undefined) ??
    reasonFor(repo.can, "administer") ??
    (repo.archived ? archivedReason(repo.fullName) : undefined)
  )
}

export type HeldAct = { key: string; words: string; reason: string }

/**
 * What the Access view says you may do: the acts you have as one sentence,
 * and only the held ones as rows, each with its reason.
 *
 * This dashboard account's own rights hold before GitHub's: without
 * `service.control` every act is held for that one reason, so it is one row
 * rather than eight rows of the same words. Without `destructive`, the acts
 * GitHub would allow that need it (deleting the repository or a branch,
 * its visibility, removing people) are one row with that reason.
 *
 * An archived repository (`archivedReason`) holds its settings, visibility
 * and people, which the abilities leave allowed so that it can be
 * unarchived; unarchiving is then what you can do. Held acts that all give
 * one reason (archived, a suspended App) are one row too, "Everything else"
 * or "Every change", and it comes last, after the rows it leaves out.
 *
 * A session Just Hub opened may not delete the repository (`hubReason`,
 * `HUB_DELETE_REASON`), which the danger zone holds too, so the sentence
 * does not offer it.
 */
export function accessSummary(
  can: GitHubAbilities,
  {
    controlReason,
    destructiveReason,
    archivedReason: archived,
    hubReason,
  }: DashboardReasons & { archivedReason?: string; hubReason?: string } = {},
): { sentence: string; held: HeldAct[] } {
  if (controlReason) {
    return {
      sentence: "You can only read here.",
      held: [{ key: "control", words: "Every change", reason: controlReason }],
    }
  }
  const unarchive = Boolean(archived) && can.administer
  const careful = destructiveReason
    ? [
        can.delete && "delete the repository",
        can.administer && !archived && "change its visibility",
        can.administer && !archived && "remove people",
        can.push && "delete branches",
      ].filter((words): words is string => Boolean(words))
    : []
  const list = abilityList(can)
    // Deleting is said in the row of what `destructive` holds.
    .filter((item) => !(item.key === "delete" && item.allowed && careful.length > 0))
    .map((item) =>
      item.key === "administer" && unarchive
        ? { ...item, allowed: false, reason: archived }
        : item.key === "delete" && item.allowed && hubReason
          ? { ...item, allowed: false, reason: hubReason }
          : item,
    )
  const allowed = [
    ...(unarchive ? ["unarchive it"] : []),
    ...list.filter((item) => item.allowed).map((item) => ABILITY_SHORT[item.key]),
  ]
  let held: HeldAct[] = list
    .filter((item) => !item.allowed)
    .map((item) => ({ key: item.key, words: item.words, reason: item.reason ?? "" }))
  if (careful.length > 0) {
    const words = joinWords(careful)
    held.push({
      key: "destructive",
      words: words.charAt(0).toUpperCase() + words.slice(1),
      reason: destructiveReason!,
    })
  }
  // The acts an archive holds are one row of its sentence, after the rows
  // held for reasons of their own (a grant the App lacks, the dashboard's).
  const archivedRows = archived ? held.filter((h) => h.reason === archived) : []
  if (archivedRows.length > 1) {
    held = [
      ...held.filter((h) => h.reason !== archived),
      { key: "rest", words: "Everything else", reason: archived! },
    ]
  }
  // One reason behind every act GitHub holds (a suspended App) is one row of
  // it, not a column of the same sentence.
  const own = held.filter((h) => h.key !== "destructive")
  if (own.length > 1 && own.every((h) => h.reason === own[0].reason)) {
    held = [
      ...held.filter((h) => h.key === "destructive"),
      {
        key: "rest",
        words: allowed.length === 0 && careful.length === 0 ? "Every change" : "Everything else",
        reason: own[0].reason,
      },
    ]
  }
  const sentence =
    held.length === 0
      ? "You can do everything here."
      : allowed.length === 0
        ? "You can only read here."
        : `You can ${joinWords(allowed)}.`
  return { sentence, held }
}

/** The roles a collaborator may be given, in GitHub's order and words. */
export const COLLABORATOR_ROLES: { value: GitHubCollaboratorRole; label: string }[] = [
  { value: "read", label: "Read" },
  { value: "triage", label: "Triage" },
  { value: "write", label: "Write" },
  { value: "maintain", label: "Maintain" },
  { value: "admin", label: "Admin" },
]

/**
 * A role as one of the five, or undefined for an organisation's own role.
 * GitHub says `pull`/`push` in some answers and `read`/`write` in others.
 */
export function collaboratorRole(role: string): GitHubCollaboratorRole | undefined {
  const value = role === "pull" ? "read" : role === "push" ? "write" : role
  return COLLABORATOR_ROLES.find((r) => r.value === value)?.value
}

/** A role in words: "Write", or an organisation's own role as GitHub names it. */
export function collaboratorRoleWord(role: string): string {
  const known = collaboratorRole(role)
  return COLLABORATOR_ROLES.find((r) => r.value === known)?.label ?? role
}

/**
 * An invitation's line under its invitee: the role, who invited, and its
 * age or that it expired. GitHub leaves the inviter or the time out of some
 * answers (`omitempty`, `omitzero`), and what it left out is not said.
 */
export function invitationLine(invitation: GitHubInvitation, now: number): string {
  const at = invitation.createdAt ? Date.parse(invitation.createdAt) : NaN
  return [
    collaboratorRoleWord(invitation.role),
    invitation.inviter && `by ${invitation.inviter}`,
    invitation.expired ? "expired" : Number.isFinite(at) ? ago(at, now) : undefined,
  ]
    .filter(Boolean)
    .join(" · ")
}

const ROLE_WORD: Record<GitHubRole, string> = {
  admin: "admin",
  maintain: "maintainer",
  write: "write access",
  triage: "triage",
  read: "read only",
}

export function roleWord(role: GitHubRole): string {
  return ROLE_WORD[role] ?? role
}

const LEVEL_WORD: Record<string, string> = { read: "read", write: "change", admin: "administer" }
const PERMISSION_WORD: Record<string, string> = {
  administration: "settings",
  contents: "code",
  issues: "issues",
  pull_requests: "pull requests",
  actions: "workflows",
  checks: "checks",
  statuses: "statuses",
  metadata: "metadata",
}

/**
 * What the App was granted on one installation, in words grouped by level:
 * "change code, issues and pull requests · read settings". Metadata, which
 * every App has, is left out.
 */
export function grantWords(permissions: Record<string, string>): string {
  const byLevel = new Map<string, string[]>()
  for (const [name, level] of Object.entries(permissions)) {
    if (name === "metadata") continue
    const list = byLevel.get(level) ?? []
    list.push(PERMISSION_WORD[name] ?? name.replace(/_/g, " "))
    byLevel.set(level, list)
  }
  const order = ["admin", "write", "read"]
  return [...byLevel.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([level, names]) => `${LEVEL_WORD[level] ?? level} ${joinWords(names)}`)
    .join(" · ")
}

/** "a", "a and b", "a, b and c". */
export function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? ""
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`
}

/** What one installation lets the App reach, in a sentence. */
export function installationWords(installation: GitHubInstallation): string {
  const who = installation.account.login
  if (installation.suspended) return `The App is suspended on ${who}.`
  return installation.repositorySelection === "all"
    ? `Installed on ${who} for every repository.`
    : `Installed on ${who} for selected repositories only.`
}

/** The settings a draft can change, every one optional as GitHub states only some. */
export type SettingsDraft = {
  name: string
  description: string
  homepage: string
  topics: string[]
  defaultBranch: string
  isTemplate: boolean
} & Partial<GitHubRepositorySettings>

const SETTING_KEYS: (keyof GitHubRepositorySettings)[] = [
  "hasIssues",
  "hasWiki",
  "hasProjects",
  "hasDiscussions",
  "allowMergeCommit",
  "allowSquashMerge",
  "allowRebaseMerge",
  "allowAutoMerge",
  "deleteBranchOnMerge",
  "allowUpdateBranch",
  "webCommitSignoffRequired",
]

/** The draft a repository's settings start from: what GitHub said, and nothing it did not. */
export function draftOf(repo: GitHubRepositoryDetail): SettingsDraft {
  const draft: SettingsDraft = {
    name: repo.name,
    description: repo.description ?? "",
    homepage: repo.homepage ?? "",
    topics: [...(repo.topics ?? [])],
    defaultBranch: repo.defaultBranch,
    isTemplate: repo.isTemplate,
  }
  for (const key of SETTING_KEYS) {
    const value = repo.settings[key]
    if (typeof value === "boolean") draft[key] = value
  }
  return draft
}

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index])

/**
 * What a save sends: only the fields the draft changed, and only settings
 * GitHub stated. An unchanged field is left out rather than sent as it was,
 * so a save never writes over a change made on GitHub meanwhile.
 */
export function settingsChanges(
  repo: GitHubRepositoryDetail,
  draft: SettingsDraft,
): GitHubRepositoryUpdate {
  const saved = draftOf(repo)
  const out: GitHubRepositoryUpdate = {}
  const name = draft.name.trim()
  if (name !== saved.name) out.name = name
  if (draft.description.trim() !== saved.description) out.description = draft.description.trim()
  if (draft.homepage.trim() !== saved.homepage) out.homepage = draft.homepage.trim()
  if (!sameList(draft.topics, saved.topics)) out.topics = [...draft.topics]
  if (draft.defaultBranch !== saved.defaultBranch) out.defaultBranch = draft.defaultBranch
  if (draft.isTemplate !== saved.isTemplate) out.isTemplate = draft.isTemplate
  for (const key of SETTING_KEYS) {
    if (typeof saved[key] !== "boolean") continue
    if (draft[key] !== saved[key]) out[key] = draft[key]
  }
  return out
}

/** How many fields a draft changed: the save bar's count. */
export function changeCount(update: GitHubRepositoryUpdate): number {
  return Object.keys(update).length
}

/** GitHub's own rule for a repository name, said before the save rather than after. */
export function nameProblem(name: string): string | undefined {
  const trimmed = name.trim()
  if (!trimmed) return "A repository needs a name."
  if (trimmed.length > 100) return "At most 100 characters."
  if (!/^[A-Za-z0-9._-]+$/.test(trimmed)) return "Letters, digits, '.', '-' and '_' only."
  if (trimmed === "." || trimmed === "..") return "Not '.' or '..'."
  return undefined
}

/** Topics as GitHub takes them: lower case, letters, digits and hyphens, 50 characters. */
export function topicProblem(topic: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(topic)) {
    return "A topic is lower-case letters, digits and hyphens, starting with a letter or digit."
  }
  return undefined
}

/** Splits what was typed into topics: commas or spaces between them, lower-cased, no repeats. */
export function parseTopics(text: string): string[] {
  const seen = new Set<string>()
  for (const part of text.split(/[\s,]+/)) {
    const topic = part.trim().toLowerCase()
    if (topic) seen.add(topic)
  }
  return [...seen]
}

/**
 * What a rename did to this server's checkouts, for the save's toast: how
 * many now fetch from the new name, and each that still fetches from the old
 * one, by its folder. Undefined when the repository has no checkout here.
 */
export function checkoutsMovedWords({
  moved,
  stuck,
  from,
  to,
}: {
  /** How many checkouts now fetch from `to`. */
  moved: number
  /** The folders of those still fetching from `from`. */
  stuck: string[]
  from: string
  to: string
}): string | undefined {
  const fetch = (n: number) => (n === 1 ? "fetches" : "fetch")
  const said = [
    moved > 0 && `${plural(moved, "checkout")} now ${fetch(moved)} from ${to}`,
    stuck.length > 0 &&
      `${joinWords(stuck)} still ${fetch(stuck.length)} from ${from}, which GitHub sends on`,
  ].filter(Boolean)
  return said.length > 0 ? `${said.join("; ")}.` : undefined
}

export type RunTone = "success" | "danger" | "warning" | "notice" | "neutral"

/**
 * A run's state as one word and its tone: what it is doing while it runs,
 * how it ended once it has. GitHub's `status` and `conclusion` are two
 * fields, and a list that showed both said "completed · success" on every row.
 */
export function runState(run: Pick<GitHubRun, "status" | "conclusion">): {
  word: string
  tone: RunTone
  live: boolean
} {
  if (run.status !== "completed") {
    const word =
      run.status === "in_progress"
        ? "running"
        : run.status === "queued" || run.status === "requested" || run.status === "pending"
          ? "queued"
          : run.status === "waiting"
            ? "waiting"
            : run.status.replace(/_/g, " ")
    return { word, tone: "notice", live: run.status === "in_progress" }
  }
  switch (run.conclusion) {
    case "success":
      return { word: "succeeded", tone: "success", live: false }
    case "failure":
    case "startup_failure":
      return { word: "failed", tone: "danger", live: false }
    case "timed_out":
      return { word: "timed out", tone: "danger", live: false }
    case "cancelled":
      return { word: "cancelled", tone: "neutral", live: false }
    case "skipped":
      return { word: "skipped", tone: "neutral", live: false }
    case "action_required":
      return { word: "needs approval", tone: "warning", live: false }
    case "neutral":
      return { word: "neutral", tone: "neutral", live: false }
    default:
      return {
        word: run.conclusion?.replace(/_/g, " ") || "completed",
        tone: "neutral",
        live: false,
      }
  }
}

/**
 * A workflow's state as a word, and GitHub's reason for it, only where it is
 * not the expected answer: an active workflow says nothing.
 */
export function actionsWorkflowState(state: string): { word: string; reason?: string } | undefined {
  switch (state) {
    case "active":
      return undefined
    case "disabled_manually":
      return { word: "disabled", reason: "Turned off on GitHub" }
    case "disabled_inactivity":
      return { word: "disabled", reason: "Turned off by GitHub after 60 days without activity" }
    case "disabled_fork":
      return { word: "disabled", reason: "Off in a fork until turned on there" }
    default:
      return { word: state.replace(/_/g, " ") }
  }
}

/** A run that is finished can be run again; one waiting or running can be cancelled. */
export function runVerbs(run: Pick<GitHubRun, "status" | "conclusion">): {
  rerun: boolean
  rerunFailed: boolean
  cancel: boolean
} {
  const done = run.status === "completed"
  const failed =
    done && ["failure", "timed_out", "cancelled", "startup_failure"].includes(run.conclusion ?? "")
  return {
    rerun: done,
    rerunFailed: failed,
    cancel: ["queued", "in_progress", "waiting", "requested", "pending"].includes(run.status),
  }
}

/**
 * Why the picked workflow's head has no **Run**, as a quiet word and the
 * reason behind it. A workflow switched off on GitHub runs on nothing, so it
 * says so; it read "Runs on its triggers" until 0.9.22.
 */
export function workflowNoRun(workflow: Pick<GitHubWorkflow, "state" | "dispatch">): {
  word: string
  reason: string
} {
  const state = actionsWorkflowState(workflow.state)
  if (state) {
    const word = state.word.charAt(0).toUpperCase() + state.word.slice(1)
    return { word, reason: workflow.dispatch.message ?? state.reason ?? word }
  }
  return {
    word: "Runs on its triggers",
    reason:
      workflow.dispatch.message ??
      "It has no workflow_dispatch trigger, so it runs only on the events it names.",
  }
}

/**
 * A number as the backend reads one (`strconv.ParseFloat`), in decimal: an
 * optional sign, digits with an optional fraction, an optional exponent.
 * `Number` took `0x10`, `0b1` and `0o7`, which the backend refuses. Linear:
 * no part of it can match the same text two ways.
 */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

/**
 * Each input's value as the Run dialog opens: its default, a boolean's as
 * the switch reads it, a choice's first option. A boolean's default is the
 * file's own word, and `True` is as much YAML's true as `true`: read as
 * written, the switch drew it off and the backend refused the "True" sent.
 */
export function dispatchStart(inputs: GitHubWorkflowInput[]): Record<string, string> {
  return Object.fromEntries(
    inputs.map((input) => [
      input.name,
      input.type === "boolean"
        ? String(input.default?.trim().toLowerCase() === "true")
        : (input.default ?? (input.type === "choice" ? (input.options?.[0] ?? "") : "")),
    ]),
  )
}

/**
 * What one dispatch input's value would be refused for, said before **Run**,
 * rule for rule as the backend's `checkInputs`: a required one left empty
 * when the file gives it no default (with one, GitHub applies it), a number
 * that is not one, and a choice that is not one of its options.
 */
export function dispatchInputProblem(
  input: Pick<GitHubWorkflowInput, "required" | "type" | "default" | "options">,
  value: string | undefined,
): string | undefined {
  const text = value?.trim() ?? ""
  if (!text) return input.required && !input.default ? "Required." : undefined
  if (input.type === "number" && !(DECIMAL.test(text) && Number.isFinite(Number(text)))) {
    return "A number."
  }
  if (input.type === "choice" && !(input.options ?? []).includes(value ?? "")) {
    return "Not one of its options."
  }
  return undefined
}

/**
 * What a dispatch sends: the inputs with a value, the blank ones left out so
 * GitHub applies their defaults, and a number without the spaces around it
 * (the backend reads " 3" as no number). A blank sent as "" was a value, and
 * the backend refuses it for a number or a choice ("is a number, not \"\""),
 * so a workflow with an optional number input left blank could not be started.
 */
export function dispatchValues(
  values: Record<string, string>,
  inputs: Pick<GitHubWorkflowInput, "name" | "type">[] = [],
): Record<string, string> {
  const numbers = new Set(inputs.filter((i) => i.type === "number").map((i) => i.name))
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value.trim() !== "")
      .map(([name, value]) => [name, numbers.has(name) ? value.trim() : value]),
  )
}

/**
 * The branches read so far as the side column lists them: the default first,
 * then the rest as GitHub lists them, each once. Past a hundred branches the
 * first page carries the default ahead of GitHub's own order, and its own
 * page lists it again.
 */
export function branchRows(branches: GitHubBranch[]): GitHubBranch[] {
  const seen = new Set<string>()
  const once = branches.filter((branch) => !seen.has(branch.name) && seen.add(branch.name))
  return once.sort((a, b) => Number(b.default) - Number(a.default))
}

/** A count of what has been read, with a `+` while GitHub has more pages of it. */
export function countSoFar(count: number, more: boolean): string {
  return more ? `${count}+` : String(count)
}

/** How a failed read of the repository is drawn. */
export type RepoFailure =
  | { kind: "missing"; message: string }
  | { kind: "reconnect"; message: string }
  | { kind: "rate"; message: string; until?: number }
  | { kind: "other"; error: Error }

export function repoFailure(error: Error): RepoFailure {
  if (error instanceof ApiError) {
    if (error.code === "github_not_found" || error.code === "github_connection") {
      return { kind: "missing", message: error.message }
    }
    if (error.code === "github_reconnect") return { kind: "reconnect", message: error.message }
    if (error.code === "github_rate_limited") {
      return {
        kind: "rate",
        message: error.message,
        until: error.retryAfterMs ? Date.now() + error.retryAfterMs : undefined,
      }
    }
  }
  return { kind: "other", error }
}

/** A label's colour as GitHub stores it (hex without `#`), or undefined when it is not one. */
export function labelColour(color: string | undefined): string | undefined {
  return color && /^[0-9a-fA-F]{6}$/.test(color) ? `#${color}` : undefined
}

/**
 * A branch name the backend takes (`githubrepos.ValidBranchName`, git's
 * `check-ref-format` rules for a branch), said in one line before Create
 * rather than as the server's refusal after it. It held only some of them
 * until 0.9.22, so `.hidden`, `a/.b`, `x.lock/y`, `HEAD` and `refs/heads/x`
 * were offered and then refused.
 */
export function branchProblem(name: string): string | undefined {
  const value = name.trim()
  if (!value) return "A branch needs a name."
  if (new TextEncoder().encode(value).length > 255) return "At most 255 characters."
  if (value.startsWith("refs/")) return "Leave out refs/."
  if (value.startsWith("-")) return "It cannot start with '-'."
  if (value.startsWith("/") || value.endsWith("/") || value.includes("//")) {
    return "No empty part between slashes."
  }
  if (value.endsWith(".")) return "It cannot end with '.'."
  if (value.includes("..")) return "No '..'."
  if (value.includes("@{") || value === "@" || value === "HEAD") {
    return "Git reads that as a revision."
  }
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    // A surrogate left alone (a half-pasted emoji) reaches the backend as
    // U+FFFD, which it refuses as it refuses invalid UTF-8.
    const lone = code >= 0xd800 && code <= 0xdfff
    if (code < 0x20 || code === 0x7f || ch === "\uFFFD" || lone) return "No control characters."
    if (ch === " ") return "No spaces."
    if ("~^:?*[\\".includes(ch)) return `No '${ch}'.`
  }
  if (value.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) {
    return "No part may start with '.' or end with '.lock'."
  }
  return undefined
}
