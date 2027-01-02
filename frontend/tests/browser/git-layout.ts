import { expect, type Page } from "@playwright/test"

/** A transition shorter than a frame can still paint the preceding column
 * sizes once. Start before releasing a held read, and measure the first
 * visible frames, including the one normal locator assertions would skip. */
export async function watchGitPane(page: Page, selector: string) {
  const frames = await page.evaluateHandle((selector) => {
    const samples: { left: number; width: number }[] = []
    const tick = () => {
      const box = document.querySelector(selector)?.getBoundingClientRect()
      if (box?.width) samples.push({ left: box.left, width: box.width })
      if (samples.length < 8) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    return samples
  }, selector)
  return async () => {
    await expect
      .poll(() => frames.evaluate((samples) => samples.length), { timeout: 15000 })
      .toBe(8)
    const measured = await frames.jsonValue()
    await frames.dispose()
    for (const key of ["left", "width"] as const) {
      const values = measured.map((sample) => sample[key])
      expect(
        Math.max(...values) - Math.min(...values),
        selector + " " + key + " " + values.join(", "),
      ).toBeLessThanOrEqual(1)
    }
  }
}
