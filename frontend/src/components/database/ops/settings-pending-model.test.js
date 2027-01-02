import { describe, expect, test } from "bun:test"
import {
  canReviewAddress,
  pendingHeadline,
  pendingItems,
  rememberWaiting,
  rememberedWaiting,
  restartTarget,
  settingsAddress,
} from "./settings-pending-model"

const waits = (name) => ({ name, mono: true, state: "restart" })

describe("the server whose settings can be reviewed", () => {
  const row = {
    id: 1,
    driver: "postgres",
    host: "localhost",
    port: "5432",
    user: "app",
    database: "shop",
  }
  const first = { ...row, source: "docker", container: { id: "a" } }
  const second = { ...row, port: "5433", source: "docker", container: { id: "b" } }

  test("a saved address waits for both the matching row and a new matching summary", () => {
    const saved = { address: settingsAddress(second), previous: first }
    expect(restartTarget(row, first, saved)).toBeUndefined()
    expect(restartTarget(row, { ...first }, saved)).toBeUndefined()
    expect(restartTarget(second, first, saved)).toBeUndefined()
    expect(restartTarget(row, second, saved)).toBeUndefined()
    expect(restartTarget(second, undefined, saved)).toBeUndefined()
    expect(restartTarget(second, second, saved)).toBe(restartTarget(second, second, null))
    expect(restartTarget(second, second, saved)).not.toBe(restartTarget(row, first, null))
  })

  test("an option-only change also invalidates a retained summary, even on the same container", () => {
    const saved = { address: settingsAddress(row), previousRow: row, previous: first }
    expect(restartTarget(row, first, saved)).toBeUndefined()
    expect(restartTarget(row, { ...first }, saved)).toBeUndefined()
    expect(restartTarget({ ...row }, first, saved)).toBeUndefined()
    expect(restartTarget({ ...row }, { ...first }, saved)).toBeDefined()
  })

  test("only a fresh agreeing pair can offer review of a superseding address", () => {
    const saved = { address: settingsAddress(second), previousRow: row, previous: first }
    const third = { ...row, port: "5434" }
    const details = { ...third, source: "docker", container: { id: "c" } }
    expect(canReviewAddress(row, { ...first }, saved)).toBe(false)
    expect(canReviewAddress({ ...row }, first, saved)).toBe(false)
    expect(canReviewAddress(third, undefined, saved)).toBe(false)
    expect(canReviewAddress(third, second, saved)).toBe(false)
    expect(canReviewAddress(second, second, saved)).toBe(false)
    expect(canReviewAddress(third, details, saved)).toBe(true)
    expect(restartTarget(third, details, saved)).toBeUndefined()
    // Another editor can also put the original address back.
    expect(canReviewAddress({ ...row }, { ...first }, saved)).toBe(true)
  })

  test("a replacement container gets a new reading and a different account cannot borrow it", () => {
    const replaced = { ...first, container: { id: "c" } }
    expect(restartTarget(row, first, null)).not.toBe(restartTarget(row, replaced, null))
    for (const field of ["id", "driver", "host", "port", "user", "database"]) {
      expect(restartTarget(row, { ...first, [field]: "other" }, null)).toBeUndefined()
    }
    expect(settingsAddress({ ...row, name: "renamed", notes: "private" })).toBe(
      settingsAddress(row),
    )
  })
})

describe("what the strip at the head of a database's settings names", () => {
  test("the parameters the server marks, each once", () => {
    expect(pendingItems([waits("shared_buffers"), waits("wal_level")], [])).toEqual({
      waiting: [waits("shared_buffers"), waits("wal_level")],
      edits: [],
    })
  })

  test("a section that speaks for a parameter takes its place, first", () => {
    const libraries = [
      { name: "pg_cron", mono: true, state: "added" },
      { name: "auto_explain", mono: true, state: "removed" },
    ]
    const { waiting } = pendingItems(
      [waits("shared_preload_libraries"), waits("shared_buffers")],
      [{ waiting: libraries, covers: ["shared_preload_libraries"] }],
    )
    expect(waiting).toEqual([...libraries, waits("shared_buffers")])
  })

  test("what a page reports and what the server marks are one item when they name the same thing", () => {
    const { waiting } = pendingItems([waits("wal_level")], [{ waiting: [waits("wal_level")] }])
    expect(waiting).toHaveLength(1)
  })

  test("unsaved edits are every section's, in the order they reported", () => {
    const { edits } = pendingItems(
      [],
      [
        { edits: [{ name: "Address", state: "changed" }] },
        { edits: [{ name: "Name", state: "changed" }] },
      ],
    )
    expect(edits.map((item) => item.name)).toEqual(["Address", "Name"])
  })

  test("the headline counts what waits, and what is typed beside it", () => {
    expect(pendingHeadline(1, 0)).toBe("1 waiting for a restart")
    expect(pendingHeadline(2, 1)).toBe("2 waiting for a restart · 1 unsaved change")
    expect(pendingHeadline(1, 3)).toBe("1 waiting for a restart · 3 unsaved changes")
  })

  test("what one page learnt is what the next one draws first, by database", () => {
    expect(rememberedWaiting(1)).toBeUndefined()
    rememberWaiting(1, [
      { ...waits("shared_buffers"), configured: "512.0 MB", configuredRaw: "65536 8kB" },
    ])
    expect(rememberedWaiting(1)[0]).not.toHaveProperty("configured")
    expect(rememberedWaiting(1)[0]).not.toHaveProperty("configuredRaw")
    expect(rememberedWaiting(1)).toEqual([waits("shared_buffers")])
    expect(rememberedWaiting(2)).toBeUndefined()
    // Nothing waiting is remembered too: the strip does not come back from an older answer.
    rememberWaiting(1, [])
    expect(rememberedWaiting(1)).toEqual([])
  })
})
