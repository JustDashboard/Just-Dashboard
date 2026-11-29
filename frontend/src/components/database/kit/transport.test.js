import { describe, expect, test } from "bun:test"
import { engineFor } from "../engine"
import { connectTargets, maskedParts, pooledTargets } from "../shell/connection-string"
import { wallWords } from "../ops/settings-model"
import { changeEffects } from "../ops/settings-tls-model"
import { plaintextWarning, tunnelled } from "./transport"

const addresses = [
  { address: "100.101.1.2", network: "tailnet" },
  { address: "10.0.0.5", network: "private" },
]

const access = (overrides = {}) => ({
  container: "shop-db",
  managed: true,
  exposure: "public",
  port: 5432,
  publicAddresses: ["203.0.113.7"],
  firewall: { active: true, open: true, allowed: [], editable: true },
  addresses,
  ...overrides,
})

const conn = (driver = "postgres") => ({
  id: 7,
  name: "shop",
  driver,
  host: "127.0.0.1",
  port: "5432",
  user: "app",
  database: "shop",
})

const targets = (a, driver) => connectTargets(conn(driver), engineFor(conn(driver)), a)
const string = (target) => maskedParts(conn(), engineFor(conn()), target).url

describe("what a published port says about encryption", () => {
  test("a port other machines reach without TLS is warned about", () => {
    for (const exposure of ["public", "allowlist"]) {
      expect(plaintextWarning(access({ encryption: "none" }), exposure)).toContain("Not encrypted")
    }
    expect(plaintextWarning(access({ encryption: "optional" }), "public")).toContain("not required")
  })

  test("nothing is warned about where it stays here, is encrypted, or is not known", () => {
    expect(plaintextWarning(access({ encryption: "none" }), "local")).toBeUndefined()
    expect(plaintextWarning(access({ encryption: "required" }), "public")).toBeUndefined()
    expect(plaintextWarning(access(), "public")).toBeUndefined()
  })

  test("a tailnet address encrypts by itself, a local network does not", () => {
    const reading = access({ encryption: "none" })
    expect(tunnelled(reading, "private", "100.101.1.2")).toBe(true)
    expect(plaintextWarning(reading, "private", "100.101.1.2")).toBeUndefined()
    expect(plaintextWarning(reading, "private", "10.0.0.5")).toContain("Not encrypted")
  })
})

describe("the strings a published database is handed out with", () => {
  test("the string for another machine asks for TLS wherever the server speaks it", () => {
    const [here, inside, anywhere] = targets(access({ encryption: "optional" }))
    expect(string(anywhere)).toEndWith("sslmode=require")
    expect(anywhere.warning).toContain("node-postgres")
    // Traffic that stays on this server keeps the string it had.
    expect(string(here)).toEndWith("sslmode=disable")
    expect(string(inside)).toEndWith("sslmode=disable")
  })

  test("once plain text is refused, every string asks", () => {
    for (const target of targets(access({ encryption: "required" }))) {
      expect(string(target)).toEndWith("sslmode=require")
    }
  })

  test("without TLS the string is what it was, and says so", () => {
    const anywhere = targets(access({ encryption: "none" }))[2]
    expect(string(anywhere)).toEndWith("sslmode=disable")
    expect(anywhere.warning).toContain("Not encrypted")
  })

  test("a MySQL string cannot ask, and says so while plain text is still taken", () => {
    expect(targets(access({ encryption: "optional" }), "mysql")[2].warning).toContain(
      "does not ask for TLS",
    )
  })

  test("the pooler is said not to encrypt, and why it is kept back", () => {
    const pooler = { port: 6432, linkedHost: "db-7-pool.jd.internal", linkedPort: 6432 }
    const open = pooledTargets(conn(), { ...pooler, exposure: "public" }, access())[2]
    expect(open.warning).toContain("does not encrypt")
    const held = pooledTargets(
      conn(),
      { ...pooler, exposure: "local" },
      access({ encryption: "required" }),
    )[2]
    expect(held.unavailable).toContain("refuses unencrypted connections")
  })
})

test("a missing firewall rule is not said to close a published container port", () => {
  const firewall = { backend: "ufw", active: true, open: false, allowed: [], editable: true }
  for (const exposure of ["public", "private"]) {
    expect(wallWords({ firewall, port: 5432, container: "shop-db", exposure })).toBe(
      "ufw does not filter a published container port",
    )
  }
  expect(wallWords({ firewall, port: 5432, container: "shop-db", exposure: "local" })).toBe(
    "ufw keeps port 5432 closed",
  )
})

test("requiring TLS says what it does to a published pooler and to linked apps", () => {
  const tls = { linked: 1, canOptional: true, container: "jd-postgres" }
  const said = changeEffects("require", tls, "PostgreSQL", "shop-pgbouncer").cautions.join(" ")
  expect(said).toContain("shop-pgbouncer (PgBouncer) is brought back to this server")
  expect(said).toContain("Redeploy each one")
})
