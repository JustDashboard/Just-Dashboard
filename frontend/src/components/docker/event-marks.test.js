import { expect, test } from "bun:test"
import { Layers } from "@/components/icons"
import { EventMark } from "./event-marks"

function mark(event) {
  return EventMark({ event }).props.children[0].props
}

test("an image event can carry a full reference in its name or behind a shortened name", () => {
  const pull = { type: "image", action: "pull" }
  const id = "mcr.microsoft.com/mssql/server:2022-latest"
  expect(mark({ ...pull, name: id.slice(0, 12), id }).id).toBe("sqlserver")
  expect(mark({ ...pull, name: "grafana/grafana:11" }).id).toBe("grafana")
  expect(mark({ type: "container", action: "start", name: "redis" }).id).toBe("docker")
})

test("an image known only by ID keeps the layers glyph", () => {
  const name = "ab".repeat(6)
  const id = "sha256:" + "ab".repeat(32)
  for (const event of [{ name }, { name, id }, { name: id }, { name, image: id }]) {
    const logo = mark({ type: "image", action: "delete", ...event })
    expect(logo.id).toBeUndefined()
    expect(logo.fallback).toBe(Layers)
  }
})
