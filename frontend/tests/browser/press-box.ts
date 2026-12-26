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
              // Tap coordinates land on whole CSS pixels. At a fractional centre
              // WebKit can hit the next button when probing the last pixel.
              const x = Math.floor(box.left + box.width / 2)
              const y = Math.floor(box.top + box.height / 2)
              const misses: string[] = []
              const check = (left: number, top: number) => {
                if (!el.contains(document.elementFromPoint(left, top))) {
                  misses.push(
                    `${el.getAttribute("aria-label") ?? el.textContent} at ${left},${top}`,
                  )
                }
              }
              // The 44 pixels centred on x run from x-22 through x+21.
              for (let i = 0; i < size; i++) {
                check(x - size / 2 + i, y)
                if (axis === "both") check(x, y - size / 2 + i)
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
