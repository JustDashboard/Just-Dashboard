import { expect, test } from "bun:test"
import { GONE, currentRow, reapply } from "./current-row"

const poll = (answer) => {
  const asked = []
  return { asked, fresh: async (within) => (asked.push(within), answer) }
}

test("a row is the one the server has now, whatever the one on screen says", async () => {
  const list = poll({ rows: [{ id: 1, target: "10.0.0.9" }, { id: 2 }] })
  const current = currentRow(list, (answer) => answer.rows)
  expect(await current({ id: 1, target: "10.0.0.2" })).toEqual({ id: 1, target: "10.0.0.9" })
  await current({ id: 2 }, Infinity)
  expect(list.asked).toEqual([undefined, Infinity])
})

test("a row that is gone is not sent back as it was", async () => {
  const gone = currentRow(poll([]), (rows) => rows)
  expect(gone({ id: 1 })).rejects.toThrow(GONE)
  expect(currentRow(poll(undefined), (rows) => rows)({ id: 1 })).rejects.toThrow(GONE)
})

test("rows without an id are told apart by what their list says", async () => {
  const byAddress = currentRow(
    poll([{ address: "192.0.2.4", reason: "office" }]),
    (rows) => rows,
    (row) => row.address,
  )
  expect(await byAddress({ address: "192.0.2.4" })).toEqual({
    address: "192.0.2.4",
    reason: "office",
  })
})

test("an edited list is sent as what was done to it, on the list as it is now", () => {
  const before = ["docker", "sudo", "video"]
  // Taken out of `sudo` by somebody else while `video` was unchecked and `audio` checked here.
  expect(reapply(before, ["docker", "sudo", "audio"], ["docker", "video", "www"])).toEqual([
    "docker",
    "www",
    "audio",
  ])
  expect(reapply(before, before, ["docker"])).toEqual(["docker"])
  expect(reapply([], ["a"], ["a"])).toEqual(["a"])
})
