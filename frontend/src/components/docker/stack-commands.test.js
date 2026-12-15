import { describe, expect, test } from "bun:test"
import { ApiError } from "@/lib/api"
import { failureReason } from "@/lib/toast"
import { composeFailure, stackVerbWords } from "./stack-commands"

describe("stackVerbWords", () => {
  test("says each compose verb as a sentence does, not as the route is named", () => {
    expect(stackVerbWords("up")).toBe("deploy")
    expect(stackVerbWords("down")).toBe("stop and remove")
    expect(stackVerbWords("update")).toBe("pull and redeploy")
    expect(stackVerbWords("restart")).toBe("restart")
    expect(stackVerbWords("stop")).toBe("stop")
  })
})

describe("composeFailure", () => {
  const exited = (body) => new ApiError(502, "unknown", JSON.stringify(body), undefined, { body })

  test("a compose run that exited badly says its status and compose's last line", () => {
    const error = exited({
      action: "stop",
      stack: "shop",
      exitCode: 1,
      output:
        " Container shop-web-1  Stopping\nError response from daemon: cannot stop container\n\n",
      duration: "2s",
    })
    expect(failureReason(error)).toStartWith("{")
    expect(failureReason(composeFailure(error))).toBe(
      "Compose exited with status 1: Error response from daemon: cannot stop container.",
    )
  })

  test("with nothing said, the status alone", () => {
    expect(failureReason(composeFailure(exited({ exitCode: 17, output: "" })))).toBe(
      "Compose exited with status 17",
    )
  })

  test("a very long last line is cut", () => {
    const said = failureReason(composeFailure(exited({ exitCode: 1, output: "x".repeat(500) })))
    expect(said.length).toBeLessThan(260)
    expect(said).toEndWith("…")
  })

  test("any other failure is left as it came", () => {
    const refused = new ApiError(403, "forbidden", "forbidden", undefined, {
      body: { error: { code: "forbidden", message: "forbidden" } },
    })
    expect(composeFailure(refused)).toBe(refused)
    const network = new Error("Not connected")
    expect(composeFailure(network)).toBe(network)
    expect(composeFailure(undefined)).toBe(undefined)
  })
})
