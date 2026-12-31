import { afterEach, expect, test } from "bun:test"
import { answers } from "./answers"
import { AT_MOST, createReadAhead, readsOf } from "./read-ahead"
import { DEAR, READS } from "./read-ahead-pages"

const admin = () => true
const reader = (capability) => capability === "read"

afterEach(() => answers.forget())

function ahead(options = {}) {
  const asked = []
  const clock = { now: 0 }
  const go = createReadAhead({
    ask: (address) => asked.push(address),
    now: () => clock.now,
    allowance: () => 120,
    ...options,
  })
  return { go, asked, clock }
}

test("a page's reads carry the names in its link", () => {
  expect(readsOf("/docker/volumes/pg_data?tab=files", admin)).toContain("/docker/volumes/pg_data")
  expect(readsOf("/deploy/7", admin)).toContain("/deploy/7/environments")
  expect(readsOf("/deploy/7/", admin)).toEqual(readsOf("/deploy/7", admin))
})

test("a page that is not an item's is not asked for as one", () => {
  expect(readsOf("/deploy/templates", admin)).toEqual([])
  expect(readsOf("/somewhere/else", admin)).toEqual([])
})

test("nothing is asked for that the account may not read", () => {
  const all = READS.flatMap(([, reads]) => reads).filter((read) => typeof read !== "string")
  expect(all.length).toBeGreaterThan(0)
  for (const [page, reads] of READS) {
    const href = page.replace(":id", "7").replace(/:[a-z]+/g, "x")
    const open = reads.filter((read) => typeof read === "string").length
    expect(readsOf(href, reader).length).toBe(open)
  }
})

test("no read listed is audited, dear, or somebody else's server", () => {
  const never =
    /\/(audit|history|reveal|export|download|search|url|imports|updates|disk-usage|exposure|coverage|resources|usage|scan|probe)(\/|\?|$)|^\/(github|git\/github|certificates\/(watched|transparency))/
  for (const [, reads] of READS)
    for (const read of reads) expect(typeof read === "string" ? read : read[0]).not.toMatch(never)
})

test("a link asks for nothing that makes the host work", () => {
  const { go, asked } = ahead()
  go("/proxy", admin)
  expect(asked).toContain("/proxy/vhosts")
  expect(asked).not.toContain("/ports")
  for (const page of ["/network/connections", "/network", "/git", "/packages", "/processes/pm2"])
    go(page, admin)
  expect(asked.filter((address) => DEAR.has(address))).toEqual([])
  // Each is still on the list of a page, whose document asks for it.
  const listed = new Set(READS.flatMap(([, reads]) => reads.map((read) => [read].flat()[0])))
  for (const address of DEAR) expect(listed).toContain(address)
})

test("hovering down a rail asks for a handful of pages and then stops, for a while", () => {
  const { go, asked, clock } = ahead()
  for (let i = 0; i < 60; i++) go(`/deploy/${i + 1}`, admin)
  expect(asked.length).toBe(AT_MOST)
  clock.now += 10_000
  go("/deploy/99", admin)
  expect(asked.length).toBeGreaterThan(AT_MOST)
})

test("nothing is asked ahead when the account is near its limit", () => {
  const { go, asked } = ahead({ allowance: () => 20 })
  go("/deploy", admin)
  expect(asked).toEqual([])
})

test("an answer that has only just landed is not asked for again", () => {
  const { go, asked } = ahead()
  const [first] = readsOf("/deploy", admin)
  answers.keep(first, { text: "[]", size: 2 }, answers.mark())
  go("/deploy", admin)
  expect(asked).not.toContain(first)
})
