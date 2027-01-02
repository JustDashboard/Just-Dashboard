import { expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { PendingStatus } from "./pending-status"
import { DOT_TONE } from "./tone"

test("rows and headers show the pending action once and never claim a live reading", () => {
  for (const [size, type] of [
    [undefined, "text-xs"],
    ["body", "text-body"],
  ]) {
    const result = renderToStaticMarkup(h(PendingStatus, { verb: "Restarting", size }))
    expect(result).toContain(`data-slot="pending-status"`)
    expect(result).toContain(type)
    expect(result).toContain(DOT_TONE.notice)
    expect(result.replace(/<[^>]+>/g, "")).toBe("Restarting…")
    expect(result).not.toContain("animate-breathe")
    expect(result).not.toContain("aria-live")
  }
})
