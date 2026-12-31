import { expect, test } from "bun:test"
import { whoseAnswers } from "./use-auth"

const status = (over = {}) => ({
  authenticated: true,
  user: { id: 1, role: "operator", username: "someone" },
  capabilities: ["read", "docker"],
  ...over,
})

test("what the tab remembers belongs to an account with what it may do", () => {
  const mine = whoseAnswers(status())
  // The same account asked about again, its permissions in another order.
  expect(whoseAnswers(status({ capabilities: ["docker", "read"] }))).toBe(mine)
  expect(whoseAnswers(status({ user: { id: 1, role: "operator", username: "renamed" } }))).toBe(
    mine,
  )
  for (const other of [
    status({ user: { id: 2, role: "operator" } }),
    status({ user: { id: 1, role: "admin" } }),
    status({ capabilities: ["read"] }),
    status({ capabilities: ["read", "docker", "system.admin"] }),
    status({ authenticated: false }),
    status({ capabilities: 5 }),
    status({ capabilities: undefined }),
    null,
  ])
    expect(whoseAnswers(other)).not.toBe(mine)
})
