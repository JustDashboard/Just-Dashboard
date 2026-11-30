import { expect, test } from "bun:test"
import {
  noteAnswer,
  pairKey,
  planWalk,
  readTime,
  RETRY_MS,
  WALK_BURST,
  WALK_PAUSE_MS,
} from "./environment-walk"

const project = (id) => ({ id, name: `p${id}`, environmentId: id + 100 })
const fleet = [project(1), project(2), project(3)]
const fresh = () => ({ answered: new Set(), failedAt: new Map() })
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
  expect(memory.answered.has(pairKey(1, 120))).toBe(true)
  expect(memory.failedAt.has(pairKey(1, 120))).toBe(false)
  expect(planWalk(wanted, fleet.slice(0, 1), memory, NOW + 2 * RETRY_MS).reads).toEqual([])
})

test("an id a project's answer named is not marked as answered against it", () => {
  const memory = fresh()
  const read = { project: fleet[1], read: "previews", ids: [121, 122] }
  noteAnswer(memory, read, { named: new Set([121]) }, NOW)
  expect(memory.answered.has(pairKey(2, 121))).toBe(false)
  expect(memory.answered.has(pairKey(2, 122))).toBe(true)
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
