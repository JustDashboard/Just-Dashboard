import type { Page } from "@playwright/test"

/**
 * Where the page rests: `boundingBox` during its four-pixel rise reads a place
 * it is leaving. A `BlurFade` block arrives the same way, and later: its slide
 * is drawn frame by frame by motion, so it has landed when its own transform
 * is gone. Two boxes read one after the other while it lands are a hair
 * apart, which `toBe` reads as a misalignment.
 *
 * Its fade is not waited for. It moves no box, and under a spec's installed
 * clock (the deploy showcase's) motion starts it at a time the page's own
 * timeline has not reached, so its end can be minutes away.
 */
export const risen = (page: Page) =>
  page.evaluate(async () => {
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => (animation as CSSAnimation).animationName === "jd-rise")
        .map((animation) => animation.finished),
    )
    const sliding = () =>
      [...document.querySelectorAll<HTMLElement>("[data-slot=blur-fade]")].some(
        (block) => block.style.transform !== "" && block.style.transform !== "none",
      )
    for (let frame = 0; frame < 120 && sliding(); frame++) {
      await new Promise((landed) => requestAnimationFrame(landed))
    }
  })

/**
 * A frame worth a picture: the fonts are in, the page has risen, and nothing
 * has changed for six frames in a row (no node or text written, no finite
 * animation or transition running). A figure counting up writes its text on
 * frames, and a pointer moved away fades its wash out, so both are waited out.
 * A looping animation (a beam, a breathing dot) never ends and is not waited
 * for. Bounded at 600 frames (ten seconds when frames are not late): a page
 * that polls may never be still for long, and a capture of it is still worth
 * taking.
 *
 * It sees the page, not the network: a read still out draws nothing until it
 * lands, so six quiet frames can pass before it does. Wait first for what the
 * read draws (a locator, `waitForResponse`), then for the frame. It counts
 * animation frames, which `page.clock` fakes, so it is not for a page whose
 * clock is paused: no frame comes until the test moves the clock.
 */
export async function stillFrame(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  await risen(page)
  await page.evaluate(async () => {
    let quiet = 0
    const observer = new MutationObserver(() => {
      quiet = 0
    })
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    })
    const moving = () =>
      document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === "running" &&
            animation.effect?.getTiming().iterations !== Infinity,
        )
    for (let frame = 0; frame < 600 && quiet < 6; frame++) {
      await new Promise((drawn) => requestAnimationFrame(drawn))
      quiet = moving() ? 0 : quiet + 1
    }
    observer.disconnect()
  })
}
