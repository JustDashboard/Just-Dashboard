import { expect, test } from "bun:test"

// One of its own: another file's conversations may have begun the shared one.
const { agentsBegan, endAgents, haveAgentsBegun, watchAgentsBegin } = await import("./begun?own")

test("the first conversation is known at once and told once its page has drawn", async () => {
  const told = []
  const stop = watchAgentsBegin(() => told.push(haveAgentsBegun()))
  let ended = 0
  // A page begins it in the middle of drawing itself.
  agentsBegan(() => ended++)
  expect(haveAgentsBegun()).toBe(true)
  expect(told).toEqual([])
  await Promise.resolve()
  expect(told).toEqual([true])

  agentsBegan(() => ended++)
  await Promise.resolve()
  expect(told).toEqual([true])
  stop()
  endAgents()
  expect(ended).toBe(1)
})
