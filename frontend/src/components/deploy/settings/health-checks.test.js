import { expect, test } from "bun:test"
import { checkProblems, newCheck } from "./health-checks"

test("a new check has a name that no other has", () => {
  const names = []
  for (let n = 0; n < 3; n++) names.push(newCheck("readiness", names).name)
  expect(names).toEqual(["Readiness check", "Readiness check 2", "Readiness check 3"])
  expect(newCheck("smoke", names).name).toBe("Smoke check")
})

test("of two checks of one name the one that is not as it was saved is told of it", () => {
  const check = (name, path = "/") => ({ name, kind: "http", required: true, config: { path } })
  const told = (checks, saved) => checkProblems(checks, saved).map(Boolean)
  const saved = [check("web"), check("up", "/up")]
  expect(checkProblems([...saved, check("web", "/new")], saved)).toEqual([
    undefined,
    undefined,
    "Another check has this name.",
  ])
  // Given the name of one that comes after it, and of one that comes before.
  expect(told([check("up"), saved[1]], saved)).toEqual([true, false])
  expect(told([saved[0], check("web", "/up")], saved)).toEqual([false, true])
  // It says all that the other does by then, and is still one too many.
  expect(told([check("web"), check("web")], [check("web"), check("web 2")])).toEqual([false, true])
  // Neither is saved: either can have another.
  expect(told([check("new"), check("new", "/2")], [])).toEqual([true, true])
  // The server tells small letters and blanks from others, and says itself that a name is missing.
  expect(told([check("web"), check("Web"), check("web "), check(""), check("")], [])).not.toContain(
    true,
  )
})
