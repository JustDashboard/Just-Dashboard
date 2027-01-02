import { afterEach, expect, test } from "bun:test"
import { deleteOrphanRule } from "./ports-firewall"

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

const rule = { number: 3, id: "fw-0a1b2c3d4e5f", raw: "9443/tcp ALLOW IN Anywhere" }

function firewall(orphanRules, fields = {}) {
  const calls = []
  globalThis.fetch = async (url, { method }) => {
    calls.push(`${method} ${url}`)
    if (method === "DELETE") return Response.json({ output: "Rule deleted" })
    return Response.json({ available: true, editable: true, rules: [rule], orphanRules, ...fields })
  }
  return calls
}

test("deletion checks the current orphan list and sends the confirmed identity", async () => {
  const calls = firewall([rule])
  await deleteOrphanRule(rule, "")
  expect(calls).toEqual([
    "GET /api/v1/ports/firewall",
    "DELETE /api/v1/firewall/rules/3?id=fw-0a1b2c3d4e5f",
  ])
})

test("a new listener keeps the unchanged firewall rule, including on retry", async () => {
  const calls = firewall([])
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(deleteOrphanRule(rule, "")).rejects.toThrow("port may now be in use")
  }
  expect(calls).toEqual(["GET /api/v1/ports/firewall", "GET /api/v1/ports/firewall"])
})

test("a replaced, renumbered or no longer editable orphan is kept", async () => {
  for (const [current, fields] of [
    [{ ...rule, id: "fw-112233445566" }],
    [{ ...rule, number: 2 }],
    [{ ...rule, raw: "9443/udp ALLOW IN Anywhere" }],
    [rule, { editable: false }],
    [rule, { available: false }],
  ]) {
    const calls = firewall([current], fields)
    await expect(deleteOrphanRule(rule, "")).rejects.toThrow("was not deleted")
    expect(calls).toEqual(["GET /api/v1/ports/firewall"])
  }
})

test("an orphan with no identity cannot fall back to a positional delete", async () => {
  const unnamed = { ...rule, id: undefined }
  const calls = firewall([unnamed])
  await expect(deleteOrphanRule(unnamed, "")).rejects.toThrow("was not deleted")
  expect(calls).toEqual(["GET /api/v1/ports/firewall"])
})
