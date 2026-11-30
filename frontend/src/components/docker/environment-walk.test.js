import { expect, test } from "bun:test"
import {
  createTabMemory,
  failedAnswer,
  forgetTab,
  noteAnswer,
  pairKey,
  planWalk,
  readTime,
  rememberName,
  RETRIES,
  RETRY_MAX_MS,
  RETRY_MS,
  WALK_BURST,
  WALK_PAUSE_MS,
} from "./environment-walk"

const project = (id) => ({ id, name: `p${id}`, environmentId: id + 100 })
const fleet = [project(1), project(2), project(3)]
const fresh = () => createTabMemory()
const NOW = 1_000_000

const shape = (reads) => reads.map((r) => `${r.project.id}/${r.read}/${r.ids.join("+")}`)

test("a preview is looked for among previews and anything else among environments, one read a project", () => {
  const { reads } = planWalk(
    [
      { id: 120, preview: false },
      { id: 121, preview: true },
    ],
    fleet,
    fresh(),
    NOW,
  )
  expect(shape(reads)).toEqual([
    "1/environments/120",
    "1/previews/121",
    "2/environments/120",
    "2/previews/121",
    "3/environments/120",
    "3/previews/121",
  ])
  expect(shape(planWalk([{ id: 120, preview: false }], fleet, fresh(), NOW).reads)).toEqual([
    "1/environments/120",
    "2/environments/120",
    "3/environments/120",
  ])
})

test("an id every project answered for is asked of nobody until a new project comes", () => {
  const memory = fresh()
  const wanted = [{ id: 500, preview: false }]
  for (const read of planWalk(wanted, fleet, memory, NOW).reads) {
    noteAnswer(memory, read, { named: new Set() }, NOW)
  }
  expect(planWalk(wanted, fleet, memory, NOW + 10 * RETRY_MS)).toEqual({
    reads: [],
    wakeAt: undefined,
  })
  // A project made since has not answered, and is the only one asked.
  expect(shape(planWalk(wanted, [...fleet, project(4)], memory, NOW).reads)).toEqual([
    "4/environments/500",
  ])
})

test("a project is held back only for the ids it answered: a staging made since is asked of it", () => {
  const memory = fresh()
  noteAnswer(
    memory,
    { project: fleet[0], read: "environments", ids: [500] },
    { named: new Set() },
    NOW,
  )
  expect(
    shape(
      planWalk(
        [
          { id: 500, preview: false },
          { id: 501, preview: false },
        ],
        fleet.slice(0, 1),
        memory,
        NOW + 1000,
      ).reads,
    ),
  ).toEqual(["1/environments/501"])
})

test("a read that failed on the way is not an answer: it is asked again once its minute is up", () => {
  const memory = fresh()
  const wanted = [{ id: 120, preview: false }]
  const [first] = planWalk(wanted, fleet.slice(0, 1), memory, NOW).reads
  noteAnswer(memory, first, { transient: true }, NOW)
  expect(planWalk(wanted, fleet.slice(0, 1), memory, NOW + 1000)).toEqual({
    reads: [],
    wakeAt: NOW + RETRY_MS,
  })
  expect(shape(planWalk(wanted, fleet.slice(0, 1), memory, NOW + RETRY_MS).reads)).toEqual([
    "1/environments/120",
  ])
  // A refusal is the server's answer, and is not asked again.
  noteAnswer(memory, first, { transient: false }, NOW + RETRY_MS)
  expect(memory.answered.has(pairKey(1, "environments", 120))).toBe(true)
  expect(memory.failed.has(pairKey(1, "environments", 120))).toBe(false)
  expect(planWalk(wanted, fleet.slice(0, 1), memory, NOW + 2 * RETRY_MS).reads).toEqual([])
})

test("an id a project's answer named is not marked as answered against it", () => {
  const memory = fresh()
  const read = { project: fleet[1], read: "previews", ids: [121, 122] }
  noteAnswer(memory, read, { named: new Set([121]) }, NOW)
  expect(memory.answered.has(pairKey(2, "previews", 121))).toBe(false)
  expect(memory.answered.has(pairKey(2, "previews", 122))).toBe(true)
})

test("the reads go a burst at a time, a pause apart", () => {
  expect(readTime(0, NOW)).toBe(NOW)
  expect(readTime(WALK_BURST - 1, NOW)).toBe(NOW)
  expect(readTime(WALK_BURST, NOW)).toBe(NOW + WALK_PAUSE_MS)
  expect(readTime(3 * WALK_BURST + 4, NOW)).toBe(NOW + 3 * WALK_PAUSE_MS)
  // Well under the session's burst of 120, refilled at ten a second.
  expect(WALK_BURST).toBeLessThan(120 / 4)
  expect((WALK_BURST * 1000) / WALK_PAUSE_MS).toBeLessThan(10)
})

test("a read that keeps failing waits twice as long each time, then is not tried again in the tab", () => {
  const memory = fresh()
  const wanted = [{ id: 120, preview: false }]
  const one = fleet.slice(0, 1)
  let at = NOW
  const waits = []
  for (let failure = 1; failure <= RETRIES; failure++) {
    const [read] = planWalk(wanted, one, memory, at).reads
    expect(read).toBeDefined()
    noteAnswer(memory, read, { transient: true }, at)
    const { reads, wakeAt } = planWalk(wanted, one, memory, at)
    expect(reads).toEqual([])
    if (failure < RETRIES) {
      waits.push(wakeAt - at)
      at = wakeAt
    } else {
      // Given up: nothing to read and nothing to wake for.
      expect(wakeAt).toBeUndefined()
    }
  }
  expect(waits).toEqual(
    [RETRY_MS, 2 * RETRY_MS, 4 * RETRY_MS, 8 * RETRY_MS].map((ms) => Math.min(ms, RETRY_MAX_MS)),
  )
  expect(planWalk(wanted, one, memory, at + 24 * 3_600_000).reads).toEqual([])
})

test("an id answered among environments is still looked for among previews once it says it is one", () => {
  const memory = fresh()
  const [read] = planWalk([{ id: 130, preview: false }], fleet.slice(0, 1), memory, NOW).reads
  noteAnswer(memory, read, { named: new Set() }, NOW)
  expect(
    shape(planWalk([{ id: 130, preview: true }], fleet.slice(0, 1), memory, NOW).reads),
  ).toEqual(["1/previews/130"])
})

test("signing out forgets the names and every answer", () => {
  const memory = fresh()
  memory.named.set(120, { projectId: 1, project: project(1), name: "Staging" })
  const [read] = planWalk([{ id: 500, preview: false }], fleet.slice(0, 1), memory, NOW).reads
  noteAnswer(memory, read, { named: new Set() }, NOW)
  noteAnswer(memory, { ...read, ids: [501] }, { transient: true }, NOW)
  forgetTab(memory)
  expect(memory.named.size + memory.answered.size + memory.failed.size).toBe(0)
})

test("a walk that began before a sign-out writes nothing after it", () => {
  const memory = fresh()
  const generation = memory.generation
  const [read] = planWalk([{ id: 500, preview: false }], fleet.slice(0, 1), memory, NOW).reads
  forgetTab(memory)
  expect(
    rememberName(memory, generation, 120, { projectId: 1, project: project(1), name: "Staging" }),
  ).toBe(false)
  noteAnswer(memory, read, { named: new Set() }, NOW, generation)
  noteAnswer(memory, read, { transient: true }, NOW, generation)
  expect(memory.named.size + memory.answered.size + memory.failed.size).toBe(0)
  // A walk of the account signed in now writes as before.
  expect(
    rememberName(memory, memory.generation, 120, {
      projectId: 1,
      project: project(1),
      name: "Staging",
    }),
  ).toBe(true)
  noteAnswer(memory, read, { named: new Set() }, NOW, memory.generation)
  expect(memory.answered.size).toBe(1)
})

test("a read the session's end refused teaches nothing; a refusal or a failure on the way does", () => {
  const refused = (status) => Object.assign(new Error("refused"), { status })
  expect(failedAnswer(refused(401))).toBeUndefined()
  expect(failedAnswer(refused(403))).toEqual({ transient: false })
  expect(failedAnswer(refused(404))).toEqual({ transient: false })
  expect(failedAnswer(refused(502))).toEqual({ transient: true })
  expect(failedAnswer(new TypeError("Failed to fetch"))).toEqual({ transient: true })
})
