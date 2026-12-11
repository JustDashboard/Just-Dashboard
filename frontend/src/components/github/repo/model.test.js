import { describe, expect, test } from "bun:test"
import { ApiError } from "@/lib/api"
import {
  actionsWorkflowState,
  abilityList,
  accessSummary,
  archivedReason,
  branchProblem,
  changeCount,
  collaboratorRole,
  collaboratorRoleWord,
  draftOf,
  grantWords,
  invitationLine,
  nameProblem,
  parseTopics,
  peopleReason,
  reasonFor,
  repoActReasons,
  repoFailure,
  runState,
  runVerbs,
  settingsChanges,
  topicProblem,
} from "./model"

const detail = (over = {}) => ({
  id: 1,
  name: "api",
  fullName: "northwind/api",
  owner: { login: "northwind", type: "Organization" },
  description: "Orders",
  visibility: "private",
  private: true,
  stars: 0,
  forks: 0,
  openIssues: 0,
  archived: false,
  fork: false,
  isTemplate: false,
  defaultBranch: "main",
  htmlUrl: "https://github.com/northwind/api",
  cloneUrl: "https://github.com/northwind/api.git",
  sshUrl: "git@github.com:northwind/api.git",
  topics: ["billing"],
  installationId: 12,
  role: "admin",
  relation: "organization",
  can: {},
  settings: { hasIssues: true, hasWiki: false, hasProjects: false, hasDiscussions: false },
  installation: {},
  ...over,
})

describe("settingsChanges", () => {
  test("an untouched draft sends nothing", () => {
    const repo = detail()
    expect(settingsChanges(repo, draftOf(repo))).toEqual({})
  })

  test("only the changed fields are sent", () => {
    const repo = detail()
    const draft = { ...draftOf(repo), description: "Orders and billing", hasWiki: true }
    expect(settingsChanges(repo, draft)).toEqual({
      description: "Orders and billing",
      hasWiki: true,
    })
    expect(changeCount(settingsChanges(repo, draft))).toBe(2)
  })

  test("a setting GitHub did not state is never sent", () => {
    const repo = detail()
    const draft = { ...draftOf(repo), allowSquashMerge: false }
    expect("allowSquashMerge" in draftOf(repo)).toBe(false)
    expect(settingsChanges(repo, draft)).toEqual({})
  })

  test("a rename, a topic list and a default branch", () => {
    const repo = detail()
    const draft = {
      ...draftOf(repo),
      name: " api-v2 ",
      topics: ["billing", "grpc"],
      defaultBranch: "trunk",
    }
    expect(settingsChanges(repo, draft)).toEqual({
      name: "api-v2",
      topics: ["billing", "grpc"],
      defaultBranch: "trunk",
    })
  })

  test("whitespace typed around a value is not a change", () => {
    const repo = detail()
    expect(settingsChanges(repo, { ...draftOf(repo), description: "Orders  " })).toEqual({})
  })
})

describe("validation", () => {
  test("repository names", () => {
    expect(nameProblem("api")).toBeUndefined()
    expect(nameProblem("")).toBeDefined()
    expect(nameProblem("has space")).toBeDefined()
    expect(nameProblem("..")).toBeDefined()
  })

  test("topics", () => {
    expect(parseTopics("Billing, grpc  grpc")).toEqual(["billing", "grpc"])
    expect(topicProblem("grpc")).toBeUndefined()
    expect(topicProblem("-x")).toBeDefined()
  })

  test("branch names", () => {
    expect(branchProblem("feature/login")).toBeUndefined()
    expect(branchProblem("a..b")).toBeDefined()
    expect(branchProblem("with space")).toBeDefined()
    expect(branchProblem("x.lock")).toBeDefined()
    expect(branchProblem("")).toBeDefined()
  })
})

describe("runs", () => {
  test("a run's word comes from its status while it runs, its conclusion after", () => {
    expect(runState({ status: "in_progress" })).toEqual({
      word: "running",
      tone: "notice",
      live: true,
    })
    expect(runState({ status: "queued" }).word).toBe("queued")
    expect(runState({ status: "completed", conclusion: "success" }).word).toBe("succeeded")
    expect(runState({ status: "completed", conclusion: "failure" }).tone).toBe("danger")
    expect(runState({ status: "completed", conclusion: "cancelled" }).word).toBe("cancelled")
  })

  test("a workflow's state is said only where it is not active", () => {
    expect(actionsWorkflowState("active")).toBeUndefined()
    expect(actionsWorkflowState("disabled_manually")?.word).toBe("disabled")
    expect(actionsWorkflowState("disabled_inactivity")?.reason).toContain("60 days")
    expect(actionsWorkflowState("deleted")).toEqual({ word: "deleted" })
  })

  test("re-run once finished, cancel while waiting or running", () => {
    expect(runVerbs({ status: "completed", conclusion: "success" })).toEqual({
      rerun: true,
      rerunFailed: false,
      cancel: false,
    })
    expect(runVerbs({ status: "completed", conclusion: "failure" }).rerunFailed).toBe(true)
    expect(runVerbs({ status: "in_progress" })).toEqual({
      rerun: false,
      rerunFailed: false,
      cancel: true,
    })
  })
})

describe("abilities", () => {
  const can = {
    administer: false,
    delete: false,
    push: true,
    merge: true,
    pulls: true,
    issues: true,
    createIssues: true,
    actions: false,
    reasons: { administer: "Your role is write; this needs admin." },
  }

  test("a false ability has its reason, a true one none", () => {
    expect(reasonFor(can, "administer")).toBe("Your role is write; this needs admin.")
    expect(reasonFor(can, "push")).toBeUndefined()
    expect(reasonFor(can, "actions")).toBeDefined()
  })

  test("the list puts what you can do first", () => {
    const list = abilityList(can)
    expect(list[0].allowed).toBe(true)
    expect(list.at(-1).allowed).toBe(false)
  })

  test("Access says what you have in one sentence and lists only what is held", () => {
    const summary = accessSummary(can)
    expect(summary.sentence).toBe(
      "You can push branches, merge, close pull requests, label issues and open issues.",
    )
    expect(summary.held.map((item) => item.key)).toEqual(["administer", "delete", "actions"])
    expect(summary.held[0].reason).toBe("Your role is write; this needs admin.")
    expect(summary.held[2].reason).toBe("GitHub does not allow this here.")
  })

  test("everything allowed is one line, and the dashboard's own rights hold first", () => {
    const all = Object.fromEntries(
      Object.keys(can)
        .filter((k) => k !== "reasons")
        .map((k) => [k, true]),
    )
    expect(accessSummary(all)).toEqual({ sentence: "You can do everything here.", held: [] })
    const viewer = accessSummary(all, { controlReason: "Read only." })
    expect(viewer.sentence).toBe("You can only read here.")
    expect(viewer.held).toEqual([{ key: "control", words: "Every change", reason: "Read only." }])
    // Without `destructive` every act that needs it is held, not only deleting
    // the repository: its visibility, removing people and deleting branches.
    const careful = accessSummary(all, { destructiveReason: "No destructive acts." })
    expect(careful.held).toEqual([
      {
        key: "destructive",
        words: "Delete the repository, change its visibility, remove people and delete branches",
        reason: "No destructive acts.",
      },
    ])
    expect(careful.sentence).not.toContain("delete")
    expect(careful.sentence).toContain("change settings")
    // A write role has only its branches to lose that way.
    const writer = accessSummary(can, { destructiveReason: "No destructive acts." })
    expect(writer.held.at(-1)).toEqual({
      key: "destructive",
      words: "Delete branches",
      reason: "No destructive acts.",
    })
  })

  test("an archived repository holds its settings and people, and can be unarchived", () => {
    const archived = archivedReason("northwind/api")
    const admin = {
      administer: true,
      delete: true,
      push: false,
      merge: false,
      pulls: false,
      issues: false,
      createIssues: false,
      actions: false,
      reasons: Object.fromEntries(
        ["push", "merge", "pulls", "issues", "createIssues", "actions"].map((k) => [k, archived]),
      ),
    }
    const summary = accessSummary(admin, { archivedReason: archived })
    expect(summary.sentence).toBe("You can unarchive it and delete it.")
    // Its settings join the acts the archive holds, all for one reason: one row.
    expect(summary.held).toEqual([{ key: "rest", words: "Everything else", reason: archived }])
    // Without `destructive` only the deletion waits for it; the rest waits for the unarchive.
    const careful = accessSummary(admin, { archivedReason: archived, destructiveReason: "No." })
    expect(careful.held).toEqual([
      { key: "rest", words: "Everything else", reason: archived },
      { key: "destructive", words: "Delete the repository", reason: "No." },
    ])
    expect(careful.sentence).toBe("You can unarchive it.")
    // Without the App's grant to administer, those rows keep their own reason
    // and the archive's acts are one row after them.
    const grant = "The GitHub App was not granted Administration: write on acme-labs."
    const ungranted = accessSummary(
      {
        ...admin,
        administer: false,
        delete: false,
        reasons: { ...admin.reasons, administer: grant, delete: grant },
      },
      { archivedReason: archived },
    )
    expect(ungranted.sentence).toBe("You can only read here.")
    expect(ungranted.held.map((h) => [h.key, h.reason])).toEqual([
      ["administer", grant],
      ["delete", grant],
      ["rest", archived],
    ])
    expect(ungranted.held.at(-1).words).toBe("Everything else")
  })

  test("acts held all for one reason are one row", () => {
    const suspended = "The GitHub App is suspended on northwind."
    const none = Object.fromEntries(
      Object.keys(can)
        .filter((k) => k !== "reasons")
        .map((k) => [k, false]),
    )
    none.reasons = Object.fromEntries(Object.keys(none).map((k) => [k, suspended]))
    expect(accessSummary(none)).toEqual({
      sentence: "You can only read here.",
      held: [{ key: "rest", words: "Every change", reason: suspended }],
    })
  })

  test("nothing allowed reads as reading only", () => {
    const none = Object.fromEntries(
      Object.keys(can)
        .filter((k) => k !== "reasons")
        .map((k) => [k, false]),
    )
    expect(accessSummary(none).sentence).toBe("You can only read here.")
    // Every act held for GitHub's one default sentence is one row of it.
    expect(accessSummary(none).held).toHaveLength(1)
    // Reasons that differ keep their rows.
    none.reasons = Object.fromEntries(Object.keys(none).map((k) => [k, `No ${k}.`]))
    expect(accessSummary(none).held).toHaveLength(8)
  })

  test("the danger acts are held where the backend or GitHub would refuse them", () => {
    const all = Object.fromEntries(
      Object.keys(can)
        .filter((k) => k !== "reasons")
        .map((k) => [k, true]),
    )
    const repo = { can: all, archived: false, fork: false, fullName: "northwind/api" }
    expect(repoActReasons(repo)).toEqual({})
    // GitHub refuses an archived repository's visibility, and so does the backend.
    expect(repoActReasons({ ...repo, archived: true })).toEqual({
      visibility: archivedReason("northwind/api"),
    })
    expect(repoActReasons({ ...repo, fork: true }).visibility).toMatch(/fork's visibility/)
    // Deleting is refused to a session Just Hub opened.
    expect(repoActReasons(repo, { hub: true }).remove).toMatch(/Just Hub/)
    expect(repoActReasons(repo, { hub: true }).visibility).toBeUndefined()
    // The dashboard account's own rights first, then GitHub's.
    expect(repoActReasons({ ...repo, fork: true }, { destructiveReason: "No." })).toEqual({
      visibility: "No.",
      remove: "No.",
    })
    expect(repoActReasons({ ...repo, archived: true }, { controlReason: "Read." })).toEqual({
      archive: "Read.",
      visibility: "Read.",
      remove: "Read.",
    })
    const writer = { ...repo, can }
    expect(repoActReasons(writer).archive).toBe("Your role is write; this needs admin.")
  })

  test("the people are held on an archived repository, removing also without destructive", () => {
    const all = Object.fromEntries(
      Object.keys(can)
        .filter((k) => k !== "reasons")
        .map((k) => [k, true]),
    )
    const repo = { can: all, archived: false, fullName: "northwind/api" }
    expect(peopleReason(repo)).toBeUndefined()
    expect(peopleReason({ ...repo, archived: true })).toBe(archivedReason("northwind/api"))
    expect(peopleReason(repo, { destructiveReason: "No." })).toBeUndefined()
    expect(peopleReason(repo, { destructiveReason: "No." }, { destructive: true })).toBe("No.")
    expect(peopleReason({ ...repo, can })).toBe("Your role is write; this needs admin.")
  })

  test("a collaborator's role in GitHub's words, an organisation's own role as it is", () => {
    expect(collaboratorRole("push")).toBe("write")
    expect(collaboratorRole("pull")).toBe("read")
    expect(collaboratorRole("maintain")).toBe("maintain")
    expect(collaboratorRole("security-manager")).toBeUndefined()
    expect(collaboratorRoleWord("write")).toBe("Write")
    expect(collaboratorRoleWord("security-manager")).toBe("security-manager")
  })

  test("an invitation's line says only what GitHub gave", () => {
    const now = Date.parse("2026-12-11T12:00:00Z")
    const invitation = {
      id: 1,
      invitee: "lee-ops",
      role: "read",
      createdAt: "2026-12-10T12:00:00Z",
      inviter: "mira-dev",
    }
    expect(invitationLine(invitation, now)).toBe("Read · by mira-dev · 1d ago")
    expect(invitationLine({ ...invitation, expired: true }, now)).toBe(
      "Read · by mira-dev · expired",
    )
    // No time and no inviter (GitHub left them out): neither is said, nothing reads "—".
    expect(invitationLine({ id: 2, invitee: "lee-ops", role: "write" }, now)).toBe("Write")
  })

  test("the grant in words, metadata left out", () => {
    expect(
      grantWords({ administration: "read", contents: "write", issues: "write", metadata: "read" }),
    ).toBe("change code and issues · read settings")
  })
})

describe("repoFailure", () => {
  test("tells the page's three answers apart", () => {
    expect(repoFailure(new ApiError(404, "github_not_found", "gone")).kind).toBe("missing")
    expect(repoFailure(new ApiError(409, "github_reconnect", "again")).kind).toBe("reconnect")
    const rate = repoFailure(
      new ApiError(429, "github_rate_limited", "spent", undefined, { retryAfterMs: 60_000 }),
    )
    expect(rate.kind).toBe("rate")
    expect(rate.until).toBeGreaterThan(Date.now())
    expect(repoFailure(new Error("x")).kind).toBe("other")
  })
})
