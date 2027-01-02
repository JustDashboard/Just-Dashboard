import { expect, test } from "bun:test"

const tab = (name) => import(`./server-build?${name}`)

test("a tab is out of date once another build answers, and not before", async () => {
  const { serverBuildRead, tabOutlivedUpdate } = await tab("updated")
  expect(tabOutlivedUpdate()).toBe(false)
  serverBuildRead({ version: "0.10.3" })
  serverBuildRead({ version: "0.10.3" })
  expect(tabOutlivedUpdate()).toBe(false)
  serverBuildRead({ version: "0.10.4" })
  expect(tabOutlivedUpdate()).toBe(true)
  // An update that was put back is the tab's own build again.
  serverBuildRead({ version: "0.10.3" })
  expect(tabOutlivedUpdate()).toBe(false)
})

test("a rebuild of the same version is another build", async () => {
  const { serverBuildRead, tabOutlivedUpdate } = await tab("rebuilt")
  serverBuildRead({ version: "0.10.3", commit: "1111111" })
  serverBuildRead({ version: "0.10.3", commit: "2222222" })
  expect(tabOutlivedUpdate()).toBe(true)
})
