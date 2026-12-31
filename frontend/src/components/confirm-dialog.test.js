import { beforeEach, describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ApiError } from "@/lib/api"
import { notify } from "@/lib/toast"
import { confirmFailed } from "./confirm-dialog"

// Sonner hands a dismissal to the next frame; there is no frame here, so it runs at once.
globalThis.requestAnimationFrame ??= (run) => {
  run()
  return 0
}
globalThis.cancelAnimationFrame ??= () => {}

const toast = (id) => notify.raw.getToasts().find((each) => each.id === id)

beforeEach(() => {
  notify.dismiss()
})

// What a confirmed action that failed says: the action, and why in the
// error's own words, whoever threw it.
describe("confirmFailed", () => {
  test("says an error the action threw itself by its message, not its class", () => {
    const id = confirmFailed("Restart api", new Error("compose restart exited with status 1"))
    expect(renderToStaticMarkup(toast(id).title).replace(/<[^>]+>/g, "")).toBe("Restart api failed")
    expect(toast(id).description).toBe("Compose restart exited with status 1")
  })

  test("says the server's refusal as the server worded it", () => {
    const refusal = new ApiError(409, "own_stack", "shop is the dashboard's own stack")
    const id = confirmFailed("Stop shop", refusal)
    expect(toast(id).description).toBe("Shop is the dashboard's own stack.")
  })

  test("says what is not an error as it is", () => {
    const id = confirmFailed("Remove volume", "the volume is in use")
    expect(toast(id).description).toBe("The volume is in use.")
  })
})
