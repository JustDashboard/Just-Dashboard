import { describe, expect, test } from "bun:test"
import { ApiError } from "@/lib/api"
import {
  actionsWorkflowState,
  abilityList,
  accessSummary,
  branchProblem,
  branchRows,
  changeCount,
  countSoFar,
  dispatchInputProblem,
  dispatchValues,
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
  workflowNoRun,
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

  test("a branch name is held to the backend's rule, not a looser one", () => {
    // Each of these was offered by Create and refused by the server.
    for (const name of [
      ".hidden",
      "feature/.hidden",
      "x.lock/y",
      "HEAD",
      "refs/heads/x",
      "a".repeat(256),
      "é".repeat(128),
    ]) {
      expect(branchProblem(name), name).toBeDefined()
    }
    expect(branchProblem("refs/heads/x")).toBe("Leave out refs/.")
    expect(branchProblem("with space")).toBe("No spaces.")
    expect(branchProblem("a~b")).toBe("No '~'.")
    expect(branchProblem("tab\there")).toBe("No control characters.")
    // What git and the backend take, the frontend takes too: a letter
    // outside ASCII, a no-break space, `@` inside a name, 255 bytes.
    for (const name of ["fix/ümlaut", "a\u00a0b", "user@host", "a".repeat(255), "v1.2/x.y"]) {
      expect(branchProblem(name), name).toBeUndefined()
    }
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

  test("a workflow without Run says why: switched off, or its own triggers", () => {
    expect(
      workflowNoRun({
        state: "disabled_manually",
        dispatch: { available: false, inputs: [], message: "Switched off on GitHub." },
      }),
    ).toEqual({ word: "Disabled", reason: "Switched off on GitHub." })
    expect(
      workflowNoRun({ state: "disabled_inactivity", dispatch: { available: false, inputs: [] } }),
    ).toEqual({ word: "Disabled", reason: "Turned off by GitHub after 60 days without activity" })
    expect(
      workflowNoRun({
        state: "active",
        dispatch: { available: false, inputs: [], message: "No workflow_dispatch trigger." },
      }),
    ).toEqual({ word: "Runs on its triggers", reason: "No workflow_dispatch trigger." })
  })

  test("a dispatch sends only the inputs given a value, and a number must be one", () => {
    expect(
      dispatchValues({ environment: "staging", note: "", replicas: "  ", dry_run: "false" }),
    ).toEqual({ environment: "staging", dry_run: "false" })
    expect(dispatchInputProblem({ required: true, type: "string" }, "")).toBe("Required.")
    expect(dispatchInputProblem({ required: true, type: "string" }, " x ")).toBeUndefined()
    expect(dispatchInputProblem({ required: false, type: "number" }, "")).toBeUndefined()
    expect(dispatchInputProblem({ required: false, type: "number" }, "3.5")).toBeUndefined()
    expect(dispatchInputProblem({ required: false, type: "number" }, "three")).toBe("A number.")
    expect(dispatchInputProblem({ required: false, type: "string" }, "three")).toBeUndefined()
  })

  test("the default branch first, and each branch once when its own page lists it again", () => {
    const branch = (name, isDefault = false) => ({
      name,
      sha: "a".repeat(40),
      protected: false,
      default: isDefault,
    })
    const rows = branchRows([
      branch("main", true),
      branch("alpha"),
      branch("beta"),
      branch("main", true),
      branch("zeta"),
    ])
    expect(rows.map((b) => b.name)).toEqual(["main", "alpha", "beta", "zeta"])
    expect(branchRows([branch("alpha"), branch("main", true)]).map((b) => b.name)).toEqual([
      "main",
      "alpha",
    ])
  })

  test("a count read so far says when GitHub has more", () => {
    expect(countSoFar(3, false)).toBe("3")
    expect(countSoFar(100, true)).toBe("100+")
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
