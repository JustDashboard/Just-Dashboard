import { expect, test } from "bun:test"
import { layerReading } from "./published-readings"

test("a binding and a translation report different ports, with owner text as fallback", () => {
  const nat = { id: "dnat", state: "observed", summary: "The owner's reading", facts: [] }
  const facts = [{ label: "Translates to", value: "172.17.0.14:8096" }]
  expect(layerReading({ ...nat, facts }, 443)).toBe("443 → 172.17.0.14:8096")
  expect(layerReading({ ...nat, facts, state: "mismatch" }, 443)).toContain("mismatch")
  expect(layerReading(nat, 443)).toBe(nat.summary)
  expect(layerReading({ ...nat, state: "new_state" }, 443)).toBe(nat.summary)
  const summary = "Docker's rule translates host port 443 to 172.17.0.2:443."
  expect(layerReading({ ...nat, summary }, 443)).toBe("443 → 172.17.0.2:443")
  expect(layerReading({ ...nat, summary }, 8443)).toBe(summary)
  const qualified = `${summary} The address has changed.`
  expect(layerReading({ ...nat, summary: qualified }, 443)).toBe(qualified)
  const ipv6 = [{ label: "Translates to", value: "[fd00::5]:8443" }]
  expect(layerReading({ ...nat, facts: ipv6 }, 443)).toBe("443 → [fd00::5]:8443")
})

test("a skipped layer, an unevaluated rule and a failed measurement stay distinct", () => {
  expect(layerReading({ id: "proxy", state: "skipped" }, 443)).toContain("Skipped")
  expect(layerReading({ id: "firewall", state: "docker_admits_unless_earlier" }, 443)).toContain(
    "may block",
  )
  expect(layerReading({ id: "external", state: "unknown" }, 443)).toBe("No retained measurement")
  expect(layerReading({ id: "external", state: "unavailable" }, 443)).toContain("Could not read")
  const refused = {
    id: "external",
    state: "refused",
    basis: "measured",
    facts: [{ value: "refused from eu" }],
  }
  expect(layerReading(refused, 443)).toBe("refused from eu")
  expect(
    layerReading({ ...refused, facts: [...refused.facts, { value: "connected from us" }] }, 443),
  ).toBe("2 retained measurements")
})
