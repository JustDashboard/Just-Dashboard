import { describe, expect, test } from "bun:test"
import { ApiError } from "@/lib/api"
import {
  actionsWorkflowState,
  abilityList,
  accessSummary,
  branchProblem,
  changeCount,
  draftOf,
  grantWords,
  listSideMost,
  listSideWidth,
  nameProblem,
  parseTopics,
  reasonFor,
  repoTabOf,
  repoTabShown,
  repoFailure,
  runState,
  runVerbs,
  settingsChanges,
  topicProblem,
} from "./model"

describe("the views in the address", () => {
  test("an old view's name lands on the view that holds it now", () => {
    expect(repoTabOf("branches")).toBe("commits")
    expect(repoTabOf("collaborators")).toBe("access")
    expect(repoTabOf("pulls")).toBe("pulls")
  })

  test("a bare address is the view last left on arrival, the Overview once the reader moved", () => {
    expect(repoTabShown(null, "settings", false)).toBe("settings")
    expect(repoTabShown(null, "issues", true)).toBe("overview")
    expect(repoTabShown("branches", "branches", true)).toBe("commits")
    expect(repoTabShown("issues", "issues", false)).toBe("issues")
  })
})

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
    const careful = accessSummary(all, { destructiveReason: "No destructive acts." })
    expect(careful.held).toEqual([
      { key: "delete", words: "Delete the repository", reason: "No destructive acts." },
    ])
    expect(careful.sentence).not.toContain("delete")
  })

  test("nothing allowed reads as reading only", () => {
    const none = Object.fromEntries(
      Object.keys(can)
        .filter((k) => k !== "reasons")
        .map((k) => [k, false]),
    )
    expect(accessSummary(none).sentence).toBe("You can only read here.")
    expect(accessSummary(none).held).toHaveLength(8)
  })

  test("the grant in words, metadata left out", () => {
    expect(
      grantWords({ administration: "read", contents: "write", issues: "write", metadata: "read" }),
    ).toBe("change code and issues · read settings")
  })
})

describe("the list beside the one read", () => {
  const side = { min: 320, max: 560 }

  test("keeps the width asked for while the row has room for the reading pane", () => {
    expect(listSideWidth(480, 1200, side, 360)).toBe(480)
    expect(listSideMost(1200, side, 360)).toBe(560)
  })

  test("gives way on a narrow row, so the reading pane keeps its least", () => {
    // 1024 wide with the sidebar open leaves a row of about 765px.
    expect(listSideWidth(560, 765, side, 360)).toBe(405)
    expect(listSideMost(765, side, 360)).toBe(405)
  })

  test("never goes under its own least, nor past its most, measured or not", () => {
    expect(listSideWidth(560, 600, side, 360)).toBe(320)
    expect(listSideWidth(100, 1200, side, 360)).toBe(320)
    expect(listSideWidth(900, 0, side, 360)).toBe(560)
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
