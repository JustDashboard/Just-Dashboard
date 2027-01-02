import { expect, test } from "bun:test"
import { join } from "node:path"
import { Glob } from "bun"
import {
  EARLY_MS,
  FRESH_MS,
  KEEP_MS,
  SWEEP_MS,
  answers as tab,
  changesSomething,
  changing,
  createAnswers,
  mayKeep,
} from "./answers"

function store(options = {}) {
  const clock = { now: 1_000_000 }
  const answers = createAnswers({ now: () => clock.now, ...options })
  const keep = (address, text = "{}") =>
    answers.keep(address, { text, size: text.length }, answers.mark(address))
  return { answers, keep, clock }
}

test("one that nobody asks for again goes all the same, some time after it is too old", () => {
  const timers = []
  const { answers, keep, clock } = store({ every: (run, ms) => timers.push({ run, ms }) })
  expect(timers.map(({ ms }) => ms)).toEqual([SWEEP_MS])
  keep("/docker/containers/")
  clock.now += KEEP_MS - SWEEP_MS
  keep("/deploy/")
  clock.now += SWEEP_MS
  timers[0].run()
  expect(answers.held().count).toBe(2)
  clock.now += 1
  timers[0].run()
  expect(answers.held()).toEqual({ count: 1, size: 2 })
  expect(answers.recall("/deploy/")).toBeDefined()
})

test("an answer is drawn again with the time it was given, until it is too old", () => {
  const { answers, keep, clock } = store()
  keep("/docker/containers/", "[1]")
  const at = clock.now
  clock.now += KEEP_MS
  expect(answers.recall("/docker/containers/")).toMatchObject({ text: "[1]", at })
  clock.now += 1
  expect(answers.recall("/docker/containers/")).toBeUndefined()
  expect(answers.held()).toEqual({ count: 0, size: 0 })
})

test("only an answer that has just landed stands for a new one", () => {
  const { answers, keep, clock } = store()
  keep("/deploy/")
  clock.now += FRESH_MS - 1
  expect(answers.fresh("/deploy/")).toBeDefined()
  clock.now += 1
  expect(answers.fresh("/deploy/")).toBeUndefined()
  expect(answers.recall("/deploy/")).toBeDefined()
})

test("what the document asked for waits longer for its page, and is then as old as any other", () => {
  const { answers, clock } = store()
  const early = () =>
    answers.keep("/deploy/", { text: "[1]", size: 3, early: true }, answers.mark())
  early()
  clock.now += EARLY_MS - 1
  // Its page, and a second reader on it a moment later.
  expect(answers.fresh("/deploy/")?.text).toBe("[1]")
  clock.now += FRESH_MS - 1
  expect(answers.fresh("/deploy/")?.text).toBe("[1]")
  // The page left and opened again.
  clock.now += 1
  expect(answers.fresh("/deploy/")).toBeUndefined()
  // One nobody came for in time.
  early()
  clock.now += EARLY_MS
  expect(answers.fresh("/deploy/")).toBeUndefined()
})

test("a change drops every answer it can have reached", () => {
  const { answers, keep } = store()
  keep("/docker/containers/")
  keep("/deploy/7")
  answers.changed("/docker/containers/web/stop")
  expect(answers.held().count).toBe(0)
})

test("a change to an account's own settings leaves the host's readings", () => {
  const { answers, keep } = store()
  keep("/docker/containers/")
  keep("/account/sessions")
  keep("/audit/?limit=50")
  answers.changed("/account/profile")
  expect(answers.recall("/docker/containers/")).toBeDefined()
  expect(answers.recall("/account/sessions")).toBeUndefined()
  expect(answers.recall("/audit/?limit=50")).toBeUndefined()
})

test("a change to hub sign-in withdraws both the account answer and the hub grant", () => {
  const { answers, keep } = store()
  for (const path of ["/dashboard/hub", "/account/profile", "/audit/", "/jobs"]) keep(path)
  answers.hear({ changed: "/account/hub-signin" })
  for (const path of ["/dashboard/hub", "/account/profile", "/audit/"])
    expect(answers.recall(path)).toBeUndefined()
  expect(answers.recall("/jobs")).toBeDefined()
})

test("starring or colouring a folder leaves everything but the folders it is listed with", () => {
  for (const path of ["/files/bookmarks", "/files/colours", "/files/colours/default"]) {
    const { answers, keep } = store()
    keep("/files/places")
    keep("/files/list?path=/srv")
    keep("/docker/containers/")
    answers.changed(path)
    expect(answers.recall("/files/places")).toBeUndefined()
    expect(answers.recall("/files/list?path=/srv")).toBeDefined()
    expect(answers.recall("/docker/containers/")).toBeDefined()
  }
})

test("an answer that set off before a change and lands after it is not kept", () => {
  const { answers } = store()
  const mark = answers.mark()
  answers.changed("/docker/containers/web/stop")
  answers.keep("/docker/containers/", { text: "[]", size: 2 }, mark)
  expect(answers.recall("/docker/containers/")).toBeUndefined()
})

test("only an exact read-only POST route is exempt from tracking", () => {
  expect(changesSomething("/assistant/models", "POST")).toBe(false)
  expect(changesSomething("/assistant/providers/custom/activate", "POST")).toBe(true)
  expect(changesSomething("/assistant/preferences", "PUT")).toBe(true)
  expect(changesSomething("/proxy/sites/preflight", "POST")).toBe(false)
  expect(changesSomething("/proxy/sites/preflight", "PUT")).toBe(true)
  expect(changesSomething("/proxy/sites/", "POST")).toBe(true)
  expect(changesSomething("/deploy/drafts/test/preflight", "POST")).toBe(true)
  expect(changesSomething("/firewall/plans/preview?x=1", "POST")).toBe(false)
  expect(changesSomething("/docker/stacks/my-app/validate", "post")).toBe(false)
  expect(changesSomething("/deploy/import/preview", "POST")).toBe(false)
  expect(changesSomething("/git/patch/check?path=%2Fsrv", "POST")).toBe(false)
  expect(changesSomething("/network/dns/dnssec-chain", "POST")).toBe(false)
  expect(changesSomething("/databases/57/mongo/document", "POST")).toBe(false)
  expect(changesSomething("/databases/57/mongo/validation/check", "POST")).toBe(false)
  for (const method of ["DELETE", "PUT", "PATCH"])
    expect(changesSomething("/firewall/plans/preview", method)).toBe(true)
  for (const path of [
    "/docker/volumes/preview",
    "/another/validate",
    "/docker/stacks/a/b/validate",
    "/git/patch/import",
    "/git/patch/stage",
    "/network/dns/",
    "/databases/57/rows",
    "/databases/57/seed",
    "/databases/57/query",
    "/databases/x/mongo/document",
    "/databases/57/mongo/documents",
    "/databases/57/mongo/documents/clone",
    "/databases/57/mongo/validation",
  ])
    expect(changesSomething(path, "POST")).toBe(true)
})

test("a recorded query only retires the audit trail, including in another tab", () => {
  for (const path of [
    "/assistant/models",
    "/proxy/sites/preflight",
    "/certificates/decode",
    "/databases/57/orm",
    "/databases/57/explain/index-candidates",
    "/deploy/7/removal-plan",
    "/firewall/plans/preview",
    "/network/protection/preview",
  ]) {
    const audit = "/audit/?limit=5"
    const settings = "/assistant"
    const keep = (address) => tab.keep(address, { text: "{}", size: 2 }, tab.mark(address))
    keep(audit)
    keep(settings)
    const finished = changing(path, "POST")
    finished()
    expect(tab.recall(audit)).toBeUndefined()
    expect(tab.recall(settings)).toBeDefined()
    keep(audit)
    expect(tab.recall(audit)).toBeDefined()
    tab.hear({ changed: "/audit/" })
    expect(tab.recall(audit)).toBeUndefined()
    expect(tab.recall(settings)).toBeDefined()
    changing(path, "PUT")()
    expect(tab.recall(settings)).toBeUndefined()
  }
})

test("a recorded preview cannot restart a save in this tab or another", () => {
  const before = tab.mark()
  const audit = tab.mark("/audit/?limit=5")
  changing("/proxy/settings/preview", "POST")()
  expect(tab.mark()).toBe(before)
  expect(tab.mark("/files/places")).toBe(before)
  expect(tab.mark("/audit/")).not.toBe(audit)
  tab.hear({ changed: "/audit/" })
  expect(tab.mark()).toBe(before)
  const after = tab.mark("/audit/")
  tab.changed("/files/bookmarks")
  expect(tab.mark()).not.toBe(before)
  expect(tab.mark("/audit/")).not.toBe(after)
})

test("a question the server skips in the audit trail leaves existing reads alone", () => {
  const mark = tab.mark()
  for (const path of [
    "/git/patch/check?path=%2Fsrv",
    "/databases/57/mongo/validation/check",
    "/databases/57/seed/plan",
    "/databases/57/rows/sql",
    "/network/dns/dnssec-chain",
    "/network/protection/sessions/preview",
  ]) {
    changing(path, "POST")()
    expect(tab.mark()).toBe(mark)
  }
})

/**
 * The POST routes in use that only ask. A star is the parameter the call fills in.
 */
const ASKING_POSTS = [
  "/assistant/models",
  "/certificates/decode",
  "/certificates/import/inspect",
  "/certificates/issue/preview",
  "/databases/*/access/preview",
  "/databases/*/classify",
  "/databases/*/explain/index-candidates",
  "/databases/*/explain/what-if",
  "/databases/*/imports/inspect",
  "/databases/*/mongo/aggregate/preview",
  "/databases/*/mongo/command/classify",
  "/databases/*/mongo/count",
  "/databases/*/mongo/document",
  "/databases/*/mongo/explain",
  "/databases/*/mongo/find",
  "/databases/*/mongo/schema",
  "/databases/*/mongo/validation/check",
  "/databases/*/orm",
  "/databases/*/redis/classify",
  "/databases/*/rows/sql",
  "/databases/*/seed/plan",
  "/deploy/*/removal-plan",
  "/deploy/game/import/preview",
  "/docker/containers/preview",
  "/docker/stacks/*/validate",
  "/firewall/plans/preview",
  "/git/patch/check",
  "/network/dns/dnssec-chain",
  "/network/dns/hosts/preview",
  "/network/dns/lookup",
  "/network/dns/tls-check",
  "/network/dns/verification-plan",
  "/network/gateway/preview",
  "/network/ipam/preview",
  "/network/probe",
  "/network/protection/preview",
  "/network/protection/sessions/preview",
  "/network/routing/routes/preview",
  "/network/routing/rules/preview",
  "/proxy/settings/preview",
  "/proxy/sites/import/preview",
  "/proxy/sites/preflight",
  "/proxy/sites/preview",
  "/proxy/streams/preview",
  "/proxy/validate",
]

/** The ones that act all the same, so that what is remembered goes. */
const ACTING_POSTS = ["/databases/*/explain", "/deploy/*/pull-requests/*/preview"]

test("every POST that passes for a question is one somebody has looked at", async () => {
  const asking = new Set()
  const acting = new Set()
  const says =
    /\/(preview|validate|explain|what-if|index-candidates|count|find|lookup|probe|inspect|classify|tls-check|verification-plan|removal-plan)$/
  for await (const file of new Glob("**/*.{ts,tsx}").scan(join(import.meta.dir, ".."))) {
    const source = await Bun.file(join(import.meta.dir, "..", file)).text()
    for (const [, call, literal] of source.matchAll(
      /\b(post|postForm|postFile|put|patch|del|api|request|send)(?:<[^()]*?>)?\(\s*(`[^`]*`|"[^"\n]*")/g,
    )) {
      const path = literal
        .slice(1, -1)
        // The database clients also spell their prefix through at(id) and base(id).
        .replace(/^\$\{(?:at|base)\([^}]+\)\}/, "/databases/*")
        .replace(/\$\{[^}]*\}/g, "*")
        .split("?", 1)[0]
      const method = call.startsWith("post") ? "POST" : call
      if (!changesSomething(path.replaceAll("*", "7"), method)) asking.add(path)
      else if (says.test(path)) acting.add(path)
    }
  }
  // A new one here: read its handler in `backend/internal/api`. One that changes nothing joins the
  // first list and `ASKS_ONLY` in `answers.ts`. One that does joins the second.
  expect([...asking].sort()).toEqual([...ASKING_POSTS].sort())
  expect([...acting].sort()).toEqual([...ACTING_POSTS].sort())
  // It reads every source file, which on a busy machine takes longer than the usual five seconds.
}, 30_000)

test("a preview built for a pull request and a plan that was measured are changes", () => {
  for (const path of ["/deploy/7/pull-requests/12/preview", "/databases/4/explain"]) {
    expect(changesSomething(path, "POST")).toBe(true)
  }
})

test("what is read to decide with, and who is signed in, are never kept", () => {
  for (const address of [
    "/docker/cleanup/preview",
    "/databases/4/upgrade/plan?to=17",
    "/network/changes/current",
    "/auth/session",
    "/terminal/sessions",
    "/databases/4/keys/meta?key=a&db=0",
  ])
    expect(mayKeep(address)).toBe(false)
  expect(mayKeep("/docker/containers/?view=summary")).toBe(true)
})

test("a poll can reuse an input until it changes, is refused or loses its session", () => {
  const { answers, keep } = store()
  const address = "/deploy/7"
  keep(address, "[1]")
  const input = answers.receipt(address, "[1]")
  keep(address, "[1]")
  expect(input.current).toBe(true)
  keep(address, "[2]")
  expect(input.current).toBe(false)
  expect(answers.receipt(address, "[1]").current).toBe(false)
  const current = answers.receipt(address, "[2]")
  answers.refused(address, { status: 404 })
  expect(current.current).toBe(false)
  keep(address, "[3]")
  const again = answers.receipt(address, "[3]")
  answers.forget()
  expect(again.current).toBe(false)
})

test("a refusal drops that address and what was made of it", () => {
  const { answers, keep } = store()
  keep("/deploy/7")
  keep("/deploy/")
  answers.keep("made", { made: 1, size: 1, reads: ["/deploy/7"] }, answers.mark())
  answers.refused("/deploy/7", { status: 404 })
  expect(answers.recall("made")).toBeUndefined()
  expect(answers.recall("/deploy/7")).toBeUndefined()
  expect(answers.recall("/deploy/")).toBeDefined()
})

test("a refusal reaches the same list under refresh=1, including a late derived result", () => {
  const { answers, keep } = store()
  const path = "/github/connections/1/pulls?page=1"
  const alias = path + "&refresh=1"
  keep(path, "[1]")
  keep("/other")
  const mark = answers.mark()
  const derived = () => answers.keep("made", { made: 1, size: 1, reads: [alias, "/other"] }, mark)
  derived()
  expect(answers.recall("made")?.made).toBe(1)
  const dropped = []
  answers.onDropped((reaches) => dropped.push([reaches(alias), reaches("/other")]))
  answers.refused(path, { status: 404 })
  expect(answers.recall("made")).toBeUndefined()
  expect(dropped).toEqual([[true, false]])
  derived()
  expect(answers.recall("made")).toBeUndefined()
  expect(answers.recall("/other")).toBeDefined()
})

test("an account refused what it was allowed before is drawn nothing from memory", () => {
  const { answers, keep } = store()
  keep("/deploy/7")
  keep("/docker/containers/")
  // Never allowed: nothing has been taken away.
  answers.refused("/security/ssh", { status: 403 })
  expect(answers.held().count).toBe(2)
  answers.refused("/deploy/7", { status: 403 })
  expect(answers.held().count).toBe(0)
})

test("forgetting drops everything, what is on its way included, and says so", () => {
  const { answers, keep } = store()
  const told = []
  answers.onDropped((reached) => told.push(reached("/anything")))
  keep("/deploy/")
  const mark = answers.mark()
  answers.forget()
  answers.keep("/deploy/", { text: "[]", size: 2 }, mark)
  expect(answers.held()).toEqual({ count: 0, size: 0 })
  expect(told).toEqual([true])
})

test("the budget lets go of what was used longest ago, and never holds one giant", () => {
  const { answers, keep } = store({ budget: 10, largest: 6 })
  keep("/a", "1234")
  keep("/b", "1234")
  answers.recall("/a")
  keep("/c", "1234")
  expect(answers.recall("/b")).toBeUndefined()
  expect(answers.recall("/a")).toBeDefined()
  keep("/d", "1234567")
  expect(answers.recall("/d")).toBeUndefined()
  expect(answers.held().size).toBe(8)
})

test("another tab's change and its signing out are this one's too, and are not passed on", () => {
  const told = []
  const { answers, keep } = store({ tell: (news) => told.push(news) })
  keep("/deploy/")
  keep("/boards/3")
  answers.hear({ changed: "/boards/3" })
  expect(answers.recall("/boards/3")).toBeUndefined()
  expect(answers.recall("/deploy/")).toBeDefined()
  answers.hear({ forgotten: true })
  expect(answers.held().count).toBe(0)
  expect(told).toEqual([])
  answers.changed("/deploy/7/stop")
  answers.forget()
  expect(told).toEqual([{ changed: "/deploy/7/stop" }, { forgotten: true }])
})

test("the last hour is the same question a moment later, and a fixed moment is not", () => {
  const { answers, keep, clock } = store()
  clock.now = Date.parse("2026-12-31T10:00:00Z")
  const hour = (at) =>
    `/logs/search2?since=${encodeURIComponent(new Date(at - 3_600_000).toISOString())}&limit=1`
  const asked = hour(clock.now)
  keep(asked, "[1]")
  expect(answers.fresh(asked)).toBeDefined()
  clock.now += 500
  expect(answers.recall(hour(clock.now))?.text).toBe("[1]")
  // Close enough to draw from, and not the answer to the new question.
  expect(answers.fresh(hour(clock.now))).toBeUndefined()
  clock.now += 10 * 60_000
  expect(answers.recall(hour(clock.now))?.text).toBe("[1]")
  expect(answers.recall(asked)).toBeUndefined()
})

test("an answer read past the server's memory is the one to remember", () => {
  const { answers, keep } = store()
  keep("/github/connections/1/pulls?page=1", "[1]")
  keep("/github/connections/1/pulls?refresh=1&page=1", "[2]")
  expect(answers.recall("/github/connections/1/pulls?page=1").text).toBe("[2]")
  keep("/github/connections/1/repositories?refresh=1", "[3]")
  expect(answers.recall("/github/connections/1/repositories").text).toBe("[3]")
  // The reader who asks for a refresh is not handed what was read without one.
  keep("/github/connections/1/pulls?page=1", "[4]")
  expect(answers.fresh("/github/connections/1/pulls?refresh=1&page=1")).toBeUndefined()
})
