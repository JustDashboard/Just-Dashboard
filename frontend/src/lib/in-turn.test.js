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
