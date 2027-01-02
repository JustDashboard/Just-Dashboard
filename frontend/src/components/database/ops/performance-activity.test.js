import { describe, expect, test } from "bun:test"
import {
  THRESHOLDS,
  behind,
  clientGroups,
  blockedBy,
  concernOf,
  countByState,
  directWaits,
  heldUp,
  lockSession,
  lockTree,
  longestRunning,
  matchesSession,
  orderSessions,
  sameRunningQuery,
  sameStop,
  stateSeconds,
  statusOf,
  stopsFor,
  tallySessions,
  waitingSessions,
} from "./performance-activity"

const session = (pid, status, extra = {}) => ({ pid, status, seconds: 0, ...extra })

describe("how long a session has been in its state", () => {
  test("an idle session is measured by its idleness, never as a running statement", () => {
    const pooled = session("7", "idle", { seconds: 0, idleSeconds: 86_400 })
    expect(stateSeconds(pooled)).toBe(86_400)
    expect(concernOf(pooled)).toBeUndefined()
  })

  test("a session idle inside a transaction is measured by the transaction", () => {
    const held = session("8", "idle_in_transaction", { idleSeconds: 2, transactionSeconds: 95 })
    expect(stateSeconds(held)).toBe(95)
    expect(concernOf(held)).toBe("open-transaction")
  })

  test("each state has its own line for too long", () => {
    expect(concernOf(session("1", "active", { seconds: THRESHOLDS.active - 1 }))).toBeUndefined()
    expect(concernOf(session("1", "active", { seconds: THRESHOLDS.active }))).toBe("long-running")
    expect(concernOf(session("2", "blocked", { seconds: THRESHOLDS.blocked }))).toBe("long-blocked")
    expect(concernOf(session("3", "background", { seconds: 9_999 }))).toBeUndefined()
  })

  test("a server that sends no shared word is read by its own", () => {
    expect(statusOf({ pid: "1", seconds: 0, state: "idle in transaction (aborted)" })).toBe(
      "idle_in_transaction",
    )
    expect(statusOf({ pid: "1", seconds: 0, state: "Sleep" })).toBe("idle")
    expect(statusOf({ pid: "1", seconds: 0, state: "Query" })).toBe("active")
  })
})

describe("the longest-running statement", () => {
  test("is never an idle session, whatever its clock says", () => {
    const sessions = [
      session("1", "idle", { seconds: 0, idleSeconds: 40_000 }),
      session("2", "active", { seconds: 12 }),
      session("3", "blocked", { seconds: 48 }),
    ]
    expect(longestRunning(sessions)?.pid).toBe("3")
  })

  test("is not the dashboard's own read of the list", () => {
    const sessions = [session("1", "active", { seconds: 90, self: true })]
    expect(longestRunning(sessions)).toBeUndefined()
  })
})

describe("who holds whom up", () => {
  test("a pid with a comma in it is matched whole", () => {
    // Oracle's pid is "sid,serial#"; the joined form of two of them cannot be split.
    const sessions = [
      session("12,3301", "idle_in_transaction"),
      session("40,77", "blocked", { blockedBy: "12,3301", blockedByPids: ["12,3301"] }),
    ]
    expect(blockedBy(sessions).get("12,3301")).toEqual(["40,77"])
    expect(blockedBy(sessions).has("12")).toBe(false)
  })

  test("a session with only the joined form names nobody", () => {
    const sessions = [session("5", "blocked", { blockedBy: "1,2" })]
    expect(blockedBy(sessions).size).toBe(0)
  })

  test("the count behind a session is the whole queue, each session once", () => {
    const sessions = [
      session("a", "idle_in_transaction"),
      session("b", "blocked", { blockedByPids: ["a"] }),
      session("c", "blocked", { blockedByPids: ["a", "b"] }),
      session("d", "blocked", { blockedByPids: ["c"] }),
    ]
    const queued = heldUp(sessions)
    expect(queued.get("a")).toBe(3)
    expect(queued.get("b")).toBe(2)
    expect(queued.get("c")).toBe(1)
    expect(queued.has("d")).toBe(false)
  })

  test("two sessions waiting on each other do not count themselves", () => {
    const ring = [
      session("x", "blocked", { blockedByPids: ["y"] }),
      session("y", "blocked", { blockedByPids: ["x"] }),
    ]
    expect(heldUp(ring).get("x")).toBe(1)
  })
})

describe("the list's order and filters", () => {
  const sessions = [
    session("1", "idle", { idleSeconds: 500 }),
    session("2", "active", { seconds: 3, user: "app", query: "SELECT 1" }),
    session("3", "blocked", { seconds: 20, blockedByPids: ["4"], application: "billing" }),
    session("4", "idle_in_transaction", { transactionSeconds: 60 }),
    session("5", "active", { seconds: 40, self: true }),
  ]

  test("the session holding others up leads, then the stuck, the working, the idle", () => {
    expect(orderSessions(sessions).map((s) => s.pid)).toEqual(["4", "3", "2", "5", "1"])
  })

  test("counts are by state", () => {
    expect(countByState(sessions)).toEqual({
      active: 2,
      blocked: 1,
      idle_in_transaction: 1,
      idle: 1,
      background: 0,
    })
  })

  test("a filter is matched against who, from what, and the statement", () => {
    expect(sessions.filter((s) => matchesSession(s, "BILL")).map((s) => s.pid)).toEqual(["3"])
    expect(sessions.filter((s) => matchesSession(s, "select")).map((s) => s.pid)).toEqual(["2"])
    expect(sessions.filter((s) => matchesSession(s, "  ")).length).toBe(5)
  })
})

describe("the ways of stopping a session", () => {
  const both = { cancel: true, kill: true }

  test("a session idle in a transaction has nothing to cancel", () => {
    expect(stopsFor(session("1", "idle_in_transaction"), both)).toEqual({
      cancel: false,
      terminate: true,
    })
  })

  test("a working session can be cancelled or terminated", () => {
    expect(stopsFor(session("1", "active"), both)).toEqual({ cancel: true, terminate: true })
    expect(stopsFor(session("1", "blocked"), both)).toEqual({ cancel: true, terminate: true })
  })

  test("the dashboard's own session and the server's own threads are never offered", () => {
    expect(stopsFor(session("1", "active", { self: true }), both)).toEqual({
      cancel: false,
      terminate: false,
    })
    expect(stopsFor(session("1", "background"), both).terminate).toBe(false)
  })

  test("an engine that cannot cancel offers only the end of the session", () => {
    expect(stopsFor(session("1", "active"), { cancel: false, kill: true })).toEqual({
      cancel: false,
      terminate: true,
    })
  })

  test("a stop stays with the reviewed session and cancellation with its statement", () => {
    const reviewed = session("12,3301", "active", {
      user: "app",
      connectedAt: "2026-10-01T05:00:00Z",
      query: "SELECT 1",
      queryStart: "2026-10-01T09:00:00Z",
    })
    const check = (change, action = "cancel") =>
      sameStop(reviewed, action, { supported: true, sessions: [{ ...reviewed, ...change }] })
    expect(check({ status: "blocked", seconds: 14 })).toBe(true)
    expect(check({ status: "idle" })).toBe(false)
    expect(check({ queryStart: "2026-10-01T09:00:00.010Z" })).toBe(false)
    expect(check({ query: "SELECT 2" })).toBe(false)
    expect(check({ status: "idle" }, "terminate")).toBe(true)
    expect(check({ connectedAt: "2026-10-01T08:30:00Z" }, "terminate")).toBe(false)
    expect(check({ self: true }, "terminate")).toBe(false)
    expect(check({ user: "other" }, "terminate")).toBe(false)
    expect(sameStop(reviewed, "terminate", { supported: true, sessions: [] })).toBe(false)
    expect(sameStop(reviewed, "cancel", { supported: false, sessions: [reviewed] })).toBe(false)
  })

  test("a start inferred from whole seconds can move within that second", () => {
    const at = (time) => session("7", "active", { queryStart: time, stateSince: time })
    const reviewed = at("2026-10-01T09:00:00.300Z")
    const check = (time) => sameStop(reviewed, "cancel", { supported: true, sessions: [at(time)] })
    expect(check("2026-10-01T09:00:00.950Z")).toBe(true)
    expect(check("2026-10-01T09:00:02.300Z")).toBe(false)
  })

  test("a lock-only blocker must still be named, and cannot replace a listed session", () => {
    const wait = { waitingPid: "2", blockingPid: "1", blockingUser: "app" }
    const locks = { supported: true, waits: [wait] }
    const listing = { supported: true, sessions: [] }
    const blocker = lockSession(lockTree(locks.waits)[0])
    expect(sameStop(blocker, "terminate", listing, locks)).toBe(true)
    const anotherWait = { ...wait, waitingPid: "3" }
    expect(sameStop(blocker, "terminate", listing, { ...locks, waits: [wait, anotherWait] })).toBe(
      true,
    )
    expect(
      sameStop(blocker, "terminate", listing, {
        ...locks,
        waits: [wait, { ...anotherWait, blockingUser: "another" }],
      }),
    ).toBe(false)
    expect(sameStop(blocker, "cancel", listing, locks)).toBe(false)
    expect(sameStop(blocker, "terminate", listing, { ...locks, waits: [] })).toBe(false)
    expect(sameStop(session("1", "idle", { user: "app" }), "terminate", listing, locks)).toBe(false)
  })

  test("a conflicting lock owner or statement rules out stopping a listed session", () => {
    const query = "x".repeat(2000) + " WHERE id = 1"
    const reviewed = session("1", "active", { user: "app", query })
    const activity = { supported: true, sessions: [reviewed] }
    const check = (change, action = "cancel") =>
      sameStop(reviewed, action, activity, {
        supported: true,
        waits: [{ waitingPid: "2", blockingPid: "1", blockingUser: "app", ...change }],
      })
    expect(check({ blockingQuery: query.slice(0, 2000) })).toBe(true)
    expect(check({ blockingQuery: query.slice(0, 50) })).toBe(false)
    expect(check({ blockingQuery: "SELECT 2" })).toBe(false)
    expect(check({ blockingUser: "another" }, "terminate")).toBe(false)
    expect(check({ blockingQuery: "SELECT 2" }, "terminate")).toBe(true)
  })

  test("an analytic query may progress, but cannot be replaced or stopped twice", () => {
    const query = { id: "q", user: "etl", query: "SELECT * FROM events", elapsed: 42 }
    expect(sameRunningQuery(query, [{ ...query, elapsed: 43, progress: 0.9 }])).toBe(true)
    expect(sameRunningQuery(query, [{ ...query, elapsed: 1 }])).toBe(false)
    expect(sameRunningQuery(query, [{ ...query, cancelled: true }])).toBe(false)
    expect(sameRunningQuery(query, [{ ...query, self: true }])).toBe(false)
    expect(sameRunningQuery(query, [{ ...query, query: "SELECT 2" }])).toBe(false)
    expect(sameRunningQuery(query, [])).toBe(false)
  })
})

describe("the tree of waits", () => {
  const wait = (waitingPid, blockingPid, extra = {}) => ({
    waitingPid,
    blockingPid,
    waitSeconds: 1,
    ...extra,
  })

  test("a queue is drawn once: a wait the queue already says is left out", () => {
    // d waits on b and on a; b waits on a. The second is said by the first.
    const waits = [wait("b", "a"), wait("d", "b"), wait("d", "a"), wait("e", "d")]
    expect(directWaits(waits).map((w) => `${w.waitingPid}>${w.blockingPid}`)).toEqual([
      "b>a",
      "d>b",
      "e>d",
    ])
    const tree = lockTree(waits)
    expect(tree.map((node) => node.pid)).toEqual(["a"])
    expect(tree[0].waiters.map((node) => node.pid)).toEqual(["b"])
    expect(tree[0].waiters[0].waiters[0].waiters.map((node) => node.pid)).toEqual(["e"])
    expect(behind(tree[0])).toBe(3)
    expect(waitingSessions(waits)).toBe(3)
  })

  test("a session waiting on two unrelated sessions stands under both", () => {
    const tree = lockTree([wait("c", "a"), wait("c", "b")])
    expect(tree.map((node) => node.pid).sort()).toEqual(["a", "b"])
    expect(tree.every((node) => node.waiters[0].pid === "c")).toBe(true)
  })

  test("the top is the session with the most behind it", () => {
    const tree = lockTree([wait("x", "small"), wait("p", "big"), wait("q", "big"), wait("r", "q")])
    expect(tree.map((node) => node.pid)).toEqual(["big", "small"])
  })

  test("a root carries what the server says of the blocker", () => {
    const tree = lockTree([
      wait("b", "a", {
        blockingUser: "app",
        blockingState: "idle in transaction",
        blockingQuery: "UPDATE t SET x = 1",
        blockingSeconds: 300,
        waitSeconds: 12,
        object: "public.t",
        mode: "RowExclusiveLock",
      }),
    ])
    expect(tree[0]).toMatchObject({
      pid: "a",
      user: "app",
      state: "idle in transaction",
      seconds: 300,
    })
    expect(tree[0].waiters[0]).toMatchObject({ pid: "b", seconds: 12 })
    expect(tree[0].waiters[0].wait.object).toBe("public.t")
  })

  test("a ring is entered once and not followed round", () => {
    const tree = lockTree([wait("a", "b", { waitSeconds: 9 }), wait("b", "a", { waitSeconds: 4 })])
    expect(tree.length).toBe(1)
    expect(tree[0].pid).toBe("b")
    const again = tree[0].waiters[0].waiters[0]
    expect(again.cycle).toBe(true)
    expect(again.waiters).toEqual([])
  })

  test("no waits is no tree", () => {
    expect(lockTree([])).toEqual([])
  })
})

describe("the session list at a glance", () => {
  const list = (sessions, supported = true) => ({ supported, sessions })

  test("counts who is working, who is held up and who holds a transaction open", () => {
    const tally = tallySessions(
      list([
        session("1", "active"),
        session("2", "blocked", { blockedByPids: ["3"] }),
        session("3", "idle_in_transaction"),
        session("4", "idle"),
        session("5", "idle"),
        session("6", "background"),
      ]),
    )
    // A session waiting on a lock is not one of the working.
    expect(tally).toEqual({ working: 1, waiting: 1, inTransaction: 1, idle: 2, onlyOwn: false })
  })

  test("says when the only one working is the page's own read", () => {
    expect(
      tallySessions(list([session("1", "active", { self: true }), session("2", "idle")])),
    ).toMatchObject({
      working: 1,
      onlyOwn: true,
    })
    expect(
      tallySessions(list([session("1", "active", { self: true }), session("2", "active")])).onlyOwn,
    ).toBe(false)
    expect(tallySessions(list([session("2", "idle")])).onlyOwn).toBe(false)
  })

  test("a list that is not one to count gives no tally", () => {
    // Refused by the engine, or empty: an account that may not list sessions.
    expect(tallySessions(list([session("1", "active")], false))).toBeUndefined()
    expect(tallySessions(list([]))).toBeUndefined()
    expect(tallySessions(undefined)).toBeUndefined()
  })
})

describe("the clients the sessions come from", () => {
  test("one node per application, with what each of its sessions is doing", () => {
    const groups = clientGroups([
      session("1", "active", { application: "shop-api" }),
      session("2", "idle", { application: "shop-api", idleSeconds: 4 }),
      session("3", "idle", { application: "Shop-API", idleSeconds: 9 }),
      session("4", "idle", { user: "reports" }),
      session("5", "background", { application: "autovacuum launcher" }),
    ])
    expect(groups.map((group) => [group.name, group.named, group.sessions])).toEqual([
      ["shop-api", "application", 3],
      ["reports", "account", 1],
    ])
    expect(groups[0].counts.active).toBe(1)
    expect(groups[0].counts.idle).toBe(2)
  })

  test("a client with a session stuck behind a lock comes first, then one holding a transaction", () => {
    const groups = clientGroups([
      session("1", "active", { application: "busy" }),
      session("2", "active", { application: "busy" }),
      session("3", "idle_in_transaction", {
        application: "checkout",
        transactionSeconds: THRESHOLDS.idleInTransaction + 5,
      }),
      session("4", "blocked", { application: "billing", seconds: 2 }),
    ])
    expect(groups.map((group) => [group.name, group.worst])).toEqual([
      ["billing", "blocked"],
      ["checkout", "open-transaction"],
      ["busy", undefined],
    ])
  })

  test("the dashboard's own read is one client, named for what it is, after its peers", () => {
    const groups = clientGroups([
      session("9", "active", { self: true, application: "pgx" }),
      session("1", "idle", { application: "psql", idleSeconds: 60 }),
    ])
    expect(groups.map((group) => [group.key, group.name])).toEqual([
      ["psql", "psql"],
      ["self", "This dashboard"],
    ])
  })
})
