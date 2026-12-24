import { expect, test } from "bun:test"
import { layerReading } from "./published-readings"

test("a binding and a translation report different ports, with owner text as fallback", () => {
  const nat = { id: "dnat", state: "observed", summary: "The owner's reading", facts: [] }
  const facts = [{ label: "Translates to", value: "172.17.0.14:8096" }]
  expect(layerReading({ ...nat, facts })).toBe("Forwards to 172.17.0.14:8096")
  expect(layerReading({ ...nat, facts, state: "mismatch" })).toContain("mismatch")
  expect(layerReading(nat)).toBe(nat.summary)
  expect(layerReading({ ...nat, state: "new_state" })).toBe(nat.summary)
})

test("a skipped layer, an unevaluated rule and a failed measurement stay distinct", () => {
  expect(layerReading({ id: "proxy", state: "skipped" })).toContain("Skipped")
  expect(layerReading({ id: "firewall", state: "docker_admits_unless_earlier" })).toContain(
    "may block",
  )
  expect(layerReading({ id: "external", state: "unknown" })).toBe("No retained measurement")
  expect(layerReading({ id: "external", state: "unavailable" })).toContain("Could not read")
  const refused = {
    id: "external",
    state: "refused",
    basis: "measured",
    facts: [{ value: "refused from eu" }],
  }
  expect(layerReading(refused)).toBe("refused from eu")
  expect(
    layerReading({ ...refused, facts: [...refused.facts, { value: "connected from us" }] }),
  ).toBe("2 retained measurements")
})
