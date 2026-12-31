import { expect, test } from "bun:test"
import { workspaceInsets } from "./workspace-viewport"

const keyboard = { scale: 1, offsetTop: 96, height: 310 }

test("the keyboard covers only the part of the workbench beyond the visible edges", () => {
  expect(workspaceInsets({ top: 48, bottom: 820 }, keyboard)).toEqual({
    above: 48,
    below: 414,
    height: 310,
    zoomed: false,
  })
  expect(workspaceInsets({ top: 155, bottom: 400 }, keyboard)).toEqual({
    above: 0,
    below: 0,
    height: 245,
    zoomed: false,
  })
})

test("a pane outside the visible area cannot grow past its own height", () => {
  expect(workspaceInsets({ top: 0, bottom: 48 }, keyboard).above).toBe(48)
  expect(workspaceInsets({ top: 500, bottom: 660 }, keyboard).below).toBe(160)
})

test("pinch zoom keeps the original grid", () => {
  expect(workspaceInsets({ top: 48, bottom: 820 }, { ...keyboard, scale: 2 })).toEqual({
    above: 0,
    below: 0,
    height: 772,
    zoomed: true,
  })
})
