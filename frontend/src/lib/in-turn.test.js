import { expect, test } from "bun:test"
import { createTurns } from "./in-turn"

/** A server that takes as long as it is told to, and rows a write replaces whole. */
function host(groups, later) {
  const turns = createTurns(later)
  const server = { groups, sent: [], asked: 0, holdRead: undefined, holdWrite: undefined }
  const read = async () => {
    server.asked++
    const said = [...server.groups]
    await server.holdRead
    return said
  }
  const write = async (path, next) => {
    const ended = turns.leaves(path)
    server.sent.push(next)
    await server.holdWrite
    server.groups = next
    ended()
  }
  /** What "Leave group" does: reads the list, and sends it back without one. */
  const leave = async (group, address = "/accounts/deploy?cwd=x") => {
    const now = await turns.inTurn([address], read)
    await write(
      "/accounts/deploy",
      now.filter((one) => one !== group),
    )
  }
  return { turns, server, read, write, leave }
}

const held = () => {
  let letGo = () => {}
  return [new Promise((done) => (letGo = done)), () => letGo()]
}
const turn = () => new Promise((done) => setTimeout(done, 5))

test("two writes pressed one right after the other both hold", async () => {
  const { server, leave } = host(["sudo", "docker", "adm"])
  await Promise.all([leave("sudo"), leave("docker")])
  expect(server.sent).toEqual([["docker", "adm"], ["adm"]])
})

test("the second waits for the first to end, however long its read and its write take", async () => {
  const { server, leave } = host(["sudo", "docker", "adm"])
  const [reading, answered] = held()
  const [writing, written] = held()
  Object.assign(server, { holdRead: reading, holdWrite: writing })
  const both = [leave("sudo"), leave("docker")]
  await turn()
  expect(server).toMatchObject({ asked: 1, sent: [] })
  answered()
  await turn()
  expect(server).toMatchObject({ asked: 1, sent: [["docker", "adm"]] })
  written()
  await Promise.all(both)
  expect(server.groups).toEqual(["adm"])
})

test("a write that was not built on a read is waited for too, when it is to the same thing", async () => {
  const { turns, server, write, leave } = host(["sudo", "docker"])
  const [writing, written] = held()
  server.holdWrite = writing
  // A dialog that sends its fields, to the row the next one is about to send back.
  const dialog = write("/accounts/deploy/", ["sudo", "docker", "www"])
  const second = leave("sudo")
  // One that changes something else holds nobody up, however long it takes.
  turns.leaves("/images/pull")
  await turn()
  expect(server.asked).toBe(0)
  written()
  await Promise.all([dialog, second])
  expect(server.sent.at(-1)).toEqual(["docker", "www"])
})

test("one that sends nothing, or could not read, gives its turn up", async () => {
  const { turns, server, read, leave } = host(["sudo", "docker"])
  const refused = turns.inTurn(["/accounts/deploy"], () => Promise.reject(new Error("502")))
  expect(refused).rejects.toThrow("502")
  // Found already done, and so not sent.
  await turns.inTurn(["/accounts/deploy"], read)
  await leave("sudo")
  expect(server.groups).toEqual(["docker"])
})

test("a turn lasts as long as the write it was given for, and no longer", async () => {
  const { turns, server, leave } = host(["sudo", "docker"])
  // An upload leaves in the moment the first switch is pressed, and takes its time.
  const first = turns.inTurn(["/accounts/deploy"], async () => ["sudo", "docker"])
  void first.then(() => turns.leaves("/files/upload"))
  const second = first.then(async () => {
    const ended = turns.leaves("/accounts/deploy/groups")
    await turn()
    server.groups = ["docker"]
    ended()
  })
  const third = leave("docker")
  await second
  await turn()
  expect(server.sent).toEqual([[]])
  await third

  // And one that leaves while the first is still out holds up nobody after it.
  const [writing, written] = held()
  server.holdWrite = writing
  server.groups = ["sudo", "docker"]
  const both = [leave("sudo"), leave("docker")]
  await turn()
  turns.leaves("/images/pull")
  written()
  await Promise.all(both)
  expect(server.groups).toEqual([])
})

test("a write that has ended by the time anybody looks is still the one of its turn", async () => {
  // The page was busy from the press on, and by then an upload is out as well.
  const looks = []
  const { turns, server, leave } = host(["sudo", "docker"], (look) => looks.push(look))
  await leave("sudo")
  turns.leaves("/files/upload")
  const second = leave("docker")
  looks.shift()()
  await turn()
  expect(server.sent).toEqual([["docker"], []])
  await second
})

test("a write with an address of its own is waited for like one of the row's", async () => {
  const { turns, server, read, leave } = host(["sudo", "docker"])
  const [ends, letEnd] = held()
  const first = turns.inTurn(["/accounts/deploy"], read).then(async () => {
    const ended = turns.leaves("/jobs")
    await ends
    server.groups = ["docker"]
    ended()
  })
  const second = leave("docker")
  await turn()
  expect(server.asked).toBe(1)
  letEnd()
  await Promise.all([first, second])
  expect(server.sent).toEqual([[]])
})

test("an editor waits for what is out, and holds nobody up", async () => {
  const { turns, server, read, write, leave } = host(["sudo", "docker"])
  const [writing, written] = held()
  server.holdWrite = writing
  const sent = write("/accounts/deploy", ["docker"])
  const opened = turns.afterWrites(["/accounts/deploy"], read)
  await turn()
  expect(server.asked).toBe(0)
  written()
  await sent
  expect(await opened).toEqual(["docker"])
  await leave("docker")
  expect(server.groups).toEqual([])
})

test("an editor waits for every save that leaves before it begins reading", async () => {
  const turns = createTurns()
  let mark = 0
  const seen = []
  const opened = turns.afterWrites(["/files/places"], async () => seen.push(mark), {
    session: new AbortController().signal,
    mark: () => mark,
  })
  expect(turns.out()).toBe(false)
  const saved = turns.leaves("/files/bookmarks")
  const coloured = turns.leaves("/files/colours")
  mark++
  await turn()
  expect(seen).toEqual([])
  saved()
  saved()
  mark++
  await turn()
  expect(turns.out()).toBe(true)
  expect(seen).toEqual([])
  coloured()
  const savedAgain = turns.leaves("/files/bookmarks")
  mark++
  await turn()
  expect(seen).toEqual([])
  savedAgain()
  mark++
  await opened
  expect(seen).toEqual([mark])
  expect(turns.out()).toBe(false)
})

test("a queued save keeps the hold when the preceding write ends, even if it sends nothing", async () => {
  const looks = []
  const turns = createTurns((look) => looks.push(look))
  const first = turns.inTurn(["/files/places"], async () => {})
  const next = turns.inTurn(["/files/bookmarks"], async () => {})
  expect(turns.out()).toBe(true)
  await first
  const saved = turns.leaves("/files/colours")
  looks.shift()()
  saved()
  await next
  expect(turns.out()).toBe(true)
  looks.shift()()
  expect(turns.out()).toBe(false)
})

test("a failed or cancelled read releases its hold even without a known address", async () => {
  const turns = createTurns()
  const failed = turns.inTurn([], async () => {
    throw new Error("offline")
  })
  expect(turns.out()).toBe(true)
  await expect(failed).rejects.toThrow("offline")
  expect(turns.out()).toBe(false)

  const owner = new AbortController()
  const reading = Promise.withResolvers()
  const asked = Promise.withResolvers()
  const pending = turns.inTurn(
    [],
    () => {
      asked.resolve()
      return reading.promise
    },
    { session: owner.signal, mark: () => 0 },
  )
  await asked.promise
  expect(turns.out()).toBe(true)
  owner.abort()
  expect(turns.out()).toBe(false)
  await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  reading.resolve()
})

test("cancelling a queued turn cannot let the next save pass a pending read", async () => {
  const looks = []
  const turns = createTurns((look) => looks.push(look))
  const path = ["/files/places"]
  const reading = Promise.withResolvers()
  const first = turns.inTurn(path, () => reading.promise)
  const owner = new AbortController()
  const skipped = turns.inTurn(path, async () => {}, { session: owner.signal, mark: () => 0 })
  owner.abort()
  await expect(skipped).rejects.toMatchObject({ name: "AbortError" })
  let started = false
  const next = turns.inTurn(path, async () => (started = true))
  await turn()
  expect(started).toBe(false)
  reading.resolve()
  await first
  looks.shift()()
  await next
  expect(started).toBe(true)
  looks.shift()()
  expect(turns.out()).toBe(false)
})

test("a session ending after the read gives the turn up before another account can send", async () => {
  const looks = []
  const turns = createTurns((look) => looks.push(look))
  const owner = new AbortController()
  const path = ["/account/workspace"]
  await turns.inTurn(path, async () => {}, { session: owner.signal, mark: () => 0 })
  expect(turns.out()).toBe(true)
  owner.abort()
  expect(turns.out()).toBe(false)
  const uploaded = turns.leaves("/files/upload")
  looks.shift()()
  await turns.inTurn(path, async () => {})
  looks.shift()()
  expect(turns.out()).toBe(true)
  uploaded()
  expect(turns.out()).toBe(false)
})

test("ending the session cannot release a write already sent", async () => {
  const looks = []
  const turns = createTurns((look) => looks.push(look))
  const owner = new AbortController()
  await turns.inTurn(["/files/places"], async () => {}, { session: owner.signal, mark: () => 0 })
  const saved = turns.leaves("/files/bookmarks")
  looks.shift()()
  owner.abort()
  expect(turns.out()).toBe(true)
  saved()
  expect(turns.out()).toBe(false)
})
