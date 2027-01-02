import { describe, expect, test } from "bun:test"
import { matchesRestart, powerRequest } from "./restart"

describe("the server confirmed for a restart", () => {
  const row = {
    id: 1,
    name: "shop",
    driver: "postgres",
    host: "localhost",
    port: "5432",
    user: "app",
    database: "shop",
    source: "docker",
  }
  const summary = {
    ...row,
    power: { via: "docker", restart: true },
    container: { id: "first", name: "shop-db" },
  }

  test("a fresh reading may repeat the target but cannot substitute another container", () => {
    expect(matchesRestart(summary, { ...summary, latencyMs: 42 })).toBe(true)
    for (const change of [
      { port: "5433" },
      { name: "other" },
      { source: "remote" },
      { container: { ...summary.container, id: "second" } },
      { container: { ...summary.container, name: "other-db" } },
      { power: { via: "docker", restart: false } },
    ]) {
      expect(matchesRestart(summary, { ...summary, ...change })).toBe(false)
    }
  })

  test("a fleet card must name the same container or unit at the same address", () => {
    const card = { ...row, container: "shop-db", containerId: "first" }
    expect(matchesRestart(card, summary)).toBe(true)
    expect(matchesRestart({ ...card, containerId: undefined }, summary)).toBe(false)
    expect(
      matchesRestart(card, { ...summary, container: { ...summary.container, id: "new" } }),
    ).toBe(false)
    expect(powerRequest(card, "stop")).toEqual({
      action: "stop",
      expectedTarget: { containerId: "first" },
    })
    expect(powerRequest(summary, "start")).toEqual({
      action: "start",
      expectedTarget: { containerId: "first" },
    })
    expect(() => powerRequest({ ...card, containerId: undefined }, "stop")).toThrow()
    expect(matchesRestart({ ...card, host: "elsewhere" }, summary)).toBe(false)
    expect(matchesRestart({ ...card, container: "other" }, summary)).toBe(false)
    const unit = {
      ...row,
      source: "host",
      unit: "postgresql.service",
      power: { via: "systemd", restart: true },
    }
    const host = { ...unit, unit: { name: unit.unit } }
    expect(powerRequest(unit, "stop")).toEqual({
      action: "stop",
      expectedTarget: { unit: unit.unit },
    })
    expect(powerRequest(host, "start")).toEqual({
      action: "start",
      expectedTarget: { unit: unit.unit },
    })
    expect(matchesRestart(unit, host)).toBe(true)
    expect(matchesRestart(unit, { ...host, unit: { name: "other.service" } })).toBe(false)
  })
})
