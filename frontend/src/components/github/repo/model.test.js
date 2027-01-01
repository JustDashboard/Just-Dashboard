import { describe, expect, test } from "bun:test"
import { ApiError } from "@/lib/api"
import {
  actionsWorkflowState,
  abilityList,
  accessSummary,
  archivedReason,
  branchProblem,
  branchRows,
  changeCount,
  checkoutsMovedWords,
  collaboratorRole,
  collaboratorRoleWord,
  countSoFar,
  dispatchInputProblem,
  dispatchStart,
  dispatchValues,
  draftOf,
  grantWords,
  invitationLine,
  listSideMost,
  listSideWidth,
  nameProblem,
  parseTopics,
  peopleReason,
  reasonFor,
  repoActReasons,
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

  test("an address naming a place but no view opens the view the place is in", () => {
    const places = (query) => new URLSearchParams(query)
    expect(repoTabShown(null, "overview", false, places("account=1&pull=42"))).toBe("pulls")
    expect(repoTabShown(null, "settings", true, places("issue=7"))).toBe("issues")
    expect(repoTabShown(null, "overview", true, places("workflow=701"))).toBe("actions")
    expect(repoTabShown(null, "overview", false, places("branch=dev"))).toBe("commits")
    // A view in the address is the view, whatever else it holds.
    expect(repoTabShown("access", "access", true, places("tab=access&pull=42"))).toBe("access")
    // Nothing that names a place: the rules above stand.
    expect(repoTabShown(null, "settings", false, places("account=1"))).toBe("settings")
    expect(repoTabShown(null, "settings", true, places("account=1"))).toBe("overview")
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
    expect(settingsChanges(draftOf(repo), draftOf(repo))).toEqual({})
  })

  test("only the changed fields are sent", () => {
    const repo = detail()
    const draft = { ...draftOf(repo), description: "Orders and billing", hasWiki: true }
    expect(settingsChanges(draftOf(repo), draft)).toEqual({
      description: "Orders and billing",
      hasWiki: true,
    })
    expect(changeCount(settingsChanges(draftOf(repo), draft))).toBe(2)
  })

  test("a setting GitHub did not state is never sent", () => {
    const repo = detail()
    const draft = { ...draftOf(repo), allowSquashMerge: false }
    expect("allowSquashMerge" in draftOf(repo)).toBe(false)
    expect(settingsChanges(draftOf(repo), draft)).toEqual({})
  })

  test("a rename, a topic list and a default branch", () => {
    const repo = detail()
    const draft = {
      ...draftOf(repo),
      name: " api-v2 ",
      topics: ["billing", "grpc"],
      defaultBranch: "trunk",
    }
    expect(settingsChanges(draftOf(repo), draft)).toEqual({
      name: "api-v2",
      topics: ["billing", "grpc"],
      defaultBranch: "trunk",
    })
  })

  test("whitespace typed around a value is not a change", () => {
    const repo = detail()
    expect(settingsChanges(draftOf(repo), { ...draftOf(repo), description: "Orders  " })).toEqual(
      {},
    )
  })

  test("a rename says where this server's checkouts now fetch from, naming any left behind", () => {
    const names = { from: "northwind/api", to: "northwind/api-v2" }
    expect(checkoutsMovedWords({ ...names, moved: 0, stuck: [] })).toBeUndefined()
    expect(checkoutsMovedWords({ ...names, moved: 1, stuck: [] })).toBe(
      "1 checkout now fetches from northwind/api-v2.",
    )
    expect(checkoutsMovedWords({ ...names, moved: 2, stuck: [] })).toBe(
      "2 checkouts now fetch from northwind/api-v2.",
    )
    expect(checkoutsMovedWords({ ...names, moved: 2, stuck: ["/srv/api-token"] })).toBe(
      "2 checkouts now fetch from northwind/api-v2; /srv/api-token still fetches from northwind/api, which GitHub sends on.",
    )
    expect(checkoutsMovedWords({ ...names, moved: 0, stuck: ["/srv/a", "/srv/b"] })).toBe(
      "/srv/a and /srv/b still fetch from northwind/api, which GitHub sends on.",
    )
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

  test("a surrogate left alone is refused, as the backend reads it as U+FFFD", () => {
    expect(branchProblem("fix/\ud83d")).toBe("No control characters.")
    expect(branchProblem("fix/\ude00x")).toBe("No control characters.")
    // A whole emoji is a letter like any other, to git and to the backend.
    expect(branchProblem("fix/\ud83d\ude00")).toBeUndefined()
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

  test("a dispatch input is held to the backend's checkInputs, rule for rule", () => {
    const number = { required: false, type: "number" }
    // strconv.ParseFloat takes these, and so does the dialog.
    for (const value of ["1e3", "-1", "+3", ".5", "5.", "-.5e-3", "00012", " 3 ", "1E3"]) {
      expect(dispatchInputProblem(number, value), value).toBeUndefined()
    }
    // `Number` took these; the backend refuses them, or reads them as no finite number.
    for (const value of ["0x10", "0b101", "0o17", "1e999", "Infinity", "NaN", "1,5", "1 000"]) {
      expect(dispatchInputProblem(number, value), value).toBe("A number.")
    }
    // A long run of digits that is not a number is answered at once (linear).
    const started = performance.now()
    expect(dispatchInputProblem(number, `${"1".repeat(50_000)}x`)).toBe("A number.")
    expect(performance.now() - started).toBeLessThan(500)

    // A required input with a default may be left blank: GitHub applies the default.
    expect(dispatchInputProblem({ required: true, type: "string", default: "eu" }, "")).toBe(
      undefined,
    )
    expect(dispatchInputProblem({ required: true, type: "string", default: "" }, "")).toBe(
      "Required.",
    )
    // A choice is one of its options, exactly as written.
    const choice = { required: false, type: "choice", options: ["staging", "production"] }
    expect(dispatchInputProblem(choice, "staging")).toBeUndefined()
    expect(dispatchInputProblem(choice, "qa")).toBe("Not one of its options.")
    expect(dispatchInputProblem({ ...choice, options: undefined }, "qa")).toBe(
      "Not one of its options.",
    )
    expect(dispatchInputProblem(choice, "")).toBeUndefined()

    // A number is sent without the spaces around it; a string as typed.
    expect(
      dispatchValues({ replicas: " 3 ", note: " hi " }, [
        { name: "replicas", type: "number" },
        { name: "note", type: "string" },
      ]),
    ).toEqual({ replicas: "3", note: " hi " })
  })

  test("the Run dialog opens on each input's default, a boolean's in any case", () => {
    expect(
      dispatchStart([
        { name: "dry_run", type: "boolean", required: false, default: "True" },
        { name: "verbose", type: "boolean", required: false, default: "FALSE" },
        { name: "trace", type: "boolean", required: false },
        { name: "environment", type: "choice", required: true, options: ["staging", "prod"] },
        { name: "region", type: "choice", required: false, default: "eu", options: ["us", "eu"] },
        { name: "replicas", type: "number", required: false },
        { name: "note", type: "string", required: false, default: "hello" },
      ]),
    ).toEqual({
      dry_run: "true",
      verbose: "false",
      trace: "false",
      environment: "staging",
      region: "eu",
      replicas: "",
      note: "hello",
    })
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
    // "Everything else" is the last row, after the one it leaves out.
    const careful = accessSummary(admin, { archivedReason: archived, destructiveReason: "No." })
    expect(careful.held).toEqual([
      { key: "destructive", words: "Delete the repository", reason: "No." },
      { key: "rest", words: "Everything else", reason: archived },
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

  test("a session Just Hub opened is not offered the delete the server refuses it", () => {
    const all = Object.fromEntries(
      Object.keys(can)
        .filter((k) => k !== "reasons")
        .map((k) => [k, true]),
    )
    const hub = "Sign in on this server itself to delete a repository."
    const summary = accessSummary(all, { hubReason: hub })
    expect(summary.sentence).toBe(
      "You can change settings, push branches, merge, close pull requests, label issues, open issues and run workflows.",
    )
    expect(summary.held).toEqual([{ key: "delete", words: "Delete the repository", reason: hub }])
    // Without `destructive` the server refuses it for that first, as one row says already.
    const careful = accessSummary(all, { hubReason: hub, destructiveReason: "No." })
    expect(careful.held.map((h) => h.key)).toEqual(["destructive"])
  })

  test("every role, grant, archive and dashboard right reads as one sentence and rows that do not repeat", () => {
    // `githubrepos.ComputeAbilities`, as the fixtures mirror it.
    const rank = { read: 1, triage: 2, write: 3, maintain: 4, admin: 5 }
    // Each act's words in the sentence (`ABILITY_SHORT`).
    const SHORT = {
      administer: "change settings",
      delete: "delete it",
      push: "push branches",
      merge: "merge",
      pulls: "close pull requests",
      issues: "label issues",
      createIssues: "open issues",
      actions: "run workflows",
    }
    const abilities = (role, granted, suspended, archived, hasIssues) => {
      const can = { reasons: {} }
      const check = (key, min, grant, unarchived) => {
        if (suspended) can.reasons[key] = "The App is suspended."
        else if (rank[role] < rank[min])
          can.reasons[key] = `Your role is ${role}; this needs ${min}.`
        else if (!granted.includes(grant)) can.reasons[key] = `Not granted ${grant}.`
        else if (unarchived && archived) can.reasons[key] = archivedReason("acme/x")
        else return (can[key] = true)
        return (can[key] = false)
      }
      check("administer", "admin", "administration", false)
      check("delete", "admin", "administration", false)
      check("push", "write", "contents", true)
      check("merge", "write", "contents", true)
      check("pulls", "triage", "pull_requests", true)
      check("issues", "triage", "issues", true)
      check("createIssues", "read", "issues", true)
      if (can.createIssues && !hasIssues) {
        can.createIssues = false
        can.reasons.createIssues = "Issues are switched off."
      }
      check("actions", "write", "actions", true)
      return can
    }
    const grants = [
      ["administration", "contents", "pull_requests", "issues", "actions"],
      ["contents", "pull_requests", "issues", "actions"],
      [],
    ]
    let seen = 0
    for (const role of Object.keys(rank))
      for (const granted of grants)
        for (const suspended of [false, true])
          for (const archived of [false, true])
            for (const hasIssues of [true, false])
              for (const rights of [{}, { destructiveReason: "No." }, { controlReason: "Read." }])
                for (const hubReason of [undefined, "Hub."]) {
                  const can = abilities(role, granted, suspended, archived, hasIssues)
                  const { sentence, held } = accessSummary(can, {
                    ...rights,
                    hubReason,
                    archivedReason: archived ? archivedReason("acme/x") : undefined,
                  })
                  const name = JSON.stringify({
                    role,
                    granted,
                    suspended,
                    archived,
                    hasIssues,
                    rights,
                    hubReason,
                  })
                  seen++
                  expect(sentence, name).toMatch(/^You can [^.]+\.$/)
                  // No row twice, no reason empty, a folded row only last.
                  expect(new Set(held.map((h) => h.words)).size, name).toBe(held.length)
                  expect(
                    held.every((h) => h.reason),
                    name,
                  ).toBe(true)
                  const folded = held.findIndex((h) => h.key === "rest" || h.key === "control")
                  expect(folded === -1 || folded === held.length - 1, name).toBe(true)
                  // Nothing held is offered in the sentence; nothing at all held reads so.
                  if (held.length === 0) expect(sentence, name).toBe("You can do everything here.")
                  if (held.some((h) => /Delete the repository/.test(h.words)))
                    expect(sentence, name).not.toContain("delete it")
                  if (archived || rights.controlReason)
                    expect(sentence, name).not.toContain("change settings")
                  if (archived && can.administer && !rights.controlReason)
                    expect(sentence, name).toContain("unarchive it")
                  const acts = Object.keys(can).filter((k) => k !== "reasons")
                  if (acts.every((k) => !can[k]) || rights.controlReason)
                    expect(sentence, name).toBe("You can only read here.")
                  // The sentence offers exactly what GitHub allows and nothing
                  // here holds: deleting waits for `destructive` and is not a
                  // Just Hub session's, settings wait for the unarchive.
                  if (rights.controlReason) continue
                  const offered = acts.filter(
                    (k) =>
                      can[k] &&
                      !(k === "delete" && (rights.destructiveReason || hubReason)) &&
                      !(k === "administer" && archived),
                  )
                  if (sentence === "You can do everything here.")
                    expect(offered.length, name).toBe(acts.length)
                  else
                    for (const k of acts)
                      expect(sentence.includes(SHORT[k]), `${name} ${k}`).toBe(offered.includes(k))
                  // Whatever it does not offer is in a row: nothing goes unsaid.
                  if (offered.length < acts.length) expect(held.length, name).toBeGreaterThan(0)
                }
    expect(seen).toBe(5 * 3 * 2 * 2 * 2 * 3 * 2)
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
