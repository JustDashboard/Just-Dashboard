import { expect, test } from "bun:test"
import { fileColumns, gitColumns, terminalColumns } from "./workspace-columns"

test("Terminal lends the sessions column to tools and restores the desktop choices", () => {
  const fit = (width) => terminalColumns(width, 480, 640, true, true)
  expect(fit(615).single).toBe(true)
  expect(fit(616).pair).toBe(true)
  expect(fit(823)).toMatchObject({ showRail: true, showTools: false })
  expect(terminalColumns(766, 480, 640, true, true, "tools")).toMatchObject({
    showRail: false,
    showTools: true,
    right: { value: 406 },
  })
  expect(terminalColumns(766, 480, 640, false, true)).toMatchObject({
    showRail: false,
    showTools: true,
  })
  expect(fit(824)).toMatchObject({
    showRail: true,
    showTools: true,
    left: { value: 208 },
    right: { value: 256 },
  })
  expect(fit(1600)).toMatchObject({ left: { value: 480 }, right: { value: 640 } })
})

test("Terminal lends its columns to the active shell when text grows", () => {
  const fit = (width, rem) => terminalColumns(width, 288, 336, true, true, undefined, rem)
  expect(fit(926, 32)).toMatchObject({ single: true, showRail: false, showTools: false })
  expect(fit(1232, 32)).toMatchObject({ pair: true, left: { min: 416 }, right: { min: 512 } })
  expect(fit(1648, 32)).toMatchObject({
    showRail: true,
    showTools: true,
    left: { value: 416 },
    right: { value: 512 },
  })
  expect(fit(1200, 16)).toMatchObject({ left: { value: 288 }, right: { value: 336 } })
})

test("Git keeps a 360px preview by lending the work list's column to the tree", () => {
  const fit = (width) => gitColumns(width, 2400, 2400)
  expect(fit(659).single).toBe(true)
  expect(fit(660).pair).toBe(true)
  expect(fit(766)).toMatchObject({ left: { value: 406 }, middle: { value: 406 } })
  expect(fit(867).pair).toBe(true)
  expect(fit(868)).toMatchObject({ pair: false, left: { value: 208 }, middle: { value: 300 } })
  expect(fit(1600)).toMatchObject({ left: { value: 480 }, middle: { value: 640 } })
})

test("Files protects the folder, with a drawer at the widths left by an embed", () => {
  const fit = (width) => fileColumns(width, 264, 320, true, true)
  expect(fit(679).single).toBe(true)
  expect(fit(680)).toMatchObject({ single: false, drawer: true, left: { value: 200 } })
  expect(fit(1063).drawer).toBe(true)
  expect(fit(1064)).toMatchObject({ drawer: false, left: { value: 264 }, right: { value: 320 } })
  expect(fit(1064).left.fit(999)).toBe(264)
  expect(fit(1064).right.fit(999)).toBe(320)
  expect(fileColumns(800, 264, 320, false, true).drawer).toBe(false)
  expect(fileColumns(1279, 440, 560, true, true).drawer).toBe(true)
  expect(fileColumns(1480, 440, 560, true, true).drawer).toBe(false)
})
