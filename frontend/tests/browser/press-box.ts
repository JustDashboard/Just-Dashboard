import { expect, type Locator } from "@playwright/test"
import { risen } from "./risen"

// A computed 44px box can be clipped by a scroll pane or covered by the
// next action. Check which control would actually receive each press.
export async function expectPressBox(control: Locator, size = 44) {
  await expect(control).toBeInViewport()
  await expectPressBoxes(control, size)
}

export async function expectPressBoxes(controls: Locator, size = 44, axis: "both" | "x" = "both") {
  await expect(controls.first()).toBeVisible()
  await risen(controls.page())
  await expect
    .poll(
      () =>
        controls.evaluateAll(
          (elements, { size, axis }) => {
            if (!elements.length) return ["no controls"]
            return elements.flatMap((el) => {
              const box = el.getBoundingClientRect()
              const cx = box.left + box.width / 2
              const cy = box.top + box.height / 2
              const x = Math.floor(cx)
              const y = Math.floor(cy)
              const hits = (left: number, top: number) =>
                el.contains(document.elementFromPoint(left, top))
              // A rem-sized control can have a centre of 400.992px while its
              // 44px touch area covers pixels 379…422. Start on either integer
              // bracketing the edge, then require all 44 consecutive hits.
              const first = (centre: number, receives: (position: number) => boolean) => {
                const start = centre - size / 2
                return receives(Math.floor(start)) ? Math.floor(start) : Math.ceil(start)
              }
              const left = first(cx, (at) => hits(at, y))
              const top = first(cy, (at) => hits(x, at))
              const misses: string[] = []
              const check = (atX: number, atY: number) => {
                if (!hits(atX, atY)) {
                  misses.push(`${el.getAttribute("aria-label") ?? el.textContent} at ${atX},${atY}`)
                }
              }
              for (let i = 0; i < size; i++) {
                check(left + i, y)
                if (axis === "both") check(x, top + i)
              }
              return misses
            })
          },
          { size, axis },
        ),
      { message: `${size}px press area for ${controls}` },
    )
    .toEqual([])
}
