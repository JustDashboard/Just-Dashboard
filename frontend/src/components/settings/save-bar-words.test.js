import { expect, test } from "bun:test"
import { appliesLine, namesLine, pendingLine } from "./save-bar-words"

test("one kind of save is said whole", () => {
  expect(appliesLine(["immediately"])).toBe("Applies immediately")
  expect(appliesLine(["next-deployment", "next-deployment"])).toBe(
    "Applies on your next deployment",
  )
  expect(appliesLine(["next-reload"])).toBe("Applies when nginx next reloads")
  expect(appliesLine(["restart"])).toBe("Applies when the server restarts")
})

test("several kinds are split at the soonest, whichever they are", () => {
  expect(appliesLine(["next-deployment", "immediately"])).toBe(
    "Some apply now, the rest on your next deployment",
  )
  // The line used to say "the rest on your next deployment" for any mix.
  expect(appliesLine(["immediately", "restart"])).toBe(
    "Some apply now, the rest when the server restarts",
  )
  expect(appliesLine(["next-reload", "immediately"])).toBe(
    "Some apply now, the rest when nginx next reloads",
  )
  expect(appliesLine(["next-deployment", "restart"])).toBe(
    "Some apply when the server restarts, the rest on your next deployment",
  )
  expect(appliesLine(["next-deployment", "restart", "immediately"])).toBe(
    "Some apply now, the rest when the server restarts or on your next deployment",
  )
})

test("the parts are named once each", () => {
  expect(namesLine([])).toBe("")
  expect(namesLine(["General"])).toBe("General")
  expect(namesLine(["General", "Build", "General", "Runtime"])).toBe("General, Build and Runtime")
})

test("a form's own note is its line, for why it cannot be saved too", () => {
  const listener = [{ name: "Listener", applies: "immediately", note: "Restarts the dashboard" }]
  expect(pendingLine(listener)).toBe("Listener · Restarts the dashboard")
  // The account's password form says what is missing in its note.
  const password = [
    { name: "Password", applies: "immediately", note: "The new passwords do not match yet" },
  ]
  expect(pendingLine(password, "New password")).toBe(
    "Password · The new passwords do not match yet",
  )
})

test("without a note, the field that cannot be saved is named", () => {
  const resolver = [{ name: "Resolver", applies: "immediately" }]
  // The line used to say that a value was out of range, and not which.
  expect(pendingLine(resolver, "Cache size")).toBe("Fix “Cache size” before saving")
  expect(pendingLine(resolver)).toBe("Resolver · Applies immediately")
})
