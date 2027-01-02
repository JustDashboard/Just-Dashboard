import { expect, test } from "bun:test"
import {
  DAY,
  HOUR,
  MINUTE,
  activeNow,
  factorLabel,
  inKeyScope,
  inUserScope,
  peopleVerdict,
  sessionGuard,
  usableKeys,
} from "./access"

const NOW = Date.parse("2026-10-14T12:00:00Z")
const ago = (ms) => new Date(NOW - ms).toISOString()
const ahead = (ms) => new Date(NOW + ms).toISOString()

const session = (over = {}) => ({
  id: "s",
  userId: 1,
  twoFactorPassed: true,
  authMethod: "totp",
  ip: "100.101.7.12",
  userAgent: "curl/8.5.0",
  createdAt: ago(3 * DAY),
  lastSeenAt: ago(10_000),
  expiresAt: ahead(27 * DAY),
  current: false,
  ...over,
})

const key = (over = {}) => ({
  id: 1,
  userId: 1,
  name: "github-actions",
  prefix: "vpsd_ab12",
  role: "limited",
  createdAt: ago(40 * DAY),
  revoked: false,
  ...over,
})

const user = (over = {}) => ({
  id: 1,
  username: "ion",
  displayName: "Ion",
  avatarVersion: 0,
  role: "admin",
  totpEnabled: true,
  disabled: false,
  mustChangePassword: false,
  lastLoginAt: ago(2 * HOUR),
  createdAt: ago(200 * DAY),
  ...over,
})

test("a session is open while it was seen inside two minutes", () => {
  expect(activeNow(session({ lastSeenAt: ago(90_000) }), NOW)).toBe(true)
  expect(activeNow(session({ lastSeenAt: ago(3 * MINUTE) }), NOW)).toBe(false)
})

test("a session says what let it in", () => {
  expect(sessionGuard(session({ twoFactorPassed: false, authMethod: "password" }))).toBe("pending")
  expect(sessionGuard(session({ authMethod: "recovery" }))).toBe("recovery")
  expect(sessionGuard(session({ authMethod: undefined }))).toBe("unknown")
  // A hub session proved a second factor on the hub: not a password alone.
  expect(sessionGuard(session({ authMethod: "hub", twoFactorPassed: true }))).toBe("hub")
})

test("the sign-in method never hides an outstanding second factor", () => {
  for (const authMethod of ["password", "passkey", "unknown"]) {
    const label = factorLabel(session({ authMethod, twoFactorPassed: false }))
    expect(label).toContain("second factor pending")
    expect(label).toContain(authMethod === "unknown" ? "not recorded" : authMethod)
  }
  expect(factorLabel(session({ authMethod: "passkey+recovery" }))).toBe("passkey and recovery code")
  expect(factorLabel(session({ authMethod: "passkey+totp" }))).toBe(
    "passkey and authenticator code",
  )
})

test("only keys that still open a door are usable, and the chips narrow them", () => {
  const keys = [
    key({ id: 1, lastUsedAt: ago(2 * HOUR), expiresAt: ahead(5 * DAY) }),
    key({ id: 2 }),
    key({ id: 3, revoked: true }),
    key({ id: 4, expiresAt: ago(DAY) }),
    key({ id: 5, lastUsedAt: ago(10 * DAY), expiresAt: ahead(200 * DAY) }),
  ]
  const usable = usableKeys(keys, NOW)
  expect(usable.map((k) => k.id)).toEqual([1, 2, 5])
  const ids = (scope) => usable.filter((k) => inKeyScope(k, scope, NOW)).map((k) => k.id)
  expect(ids("all")).toEqual([1, 2, 5])
  expect(ids("week")).toEqual([1])
  expect(ids("unused")).toEqual([2])
  expect(ids("expiring")).toEqual([1])
})

test("the users verdict is amber only while an administrator is on a password alone", () => {
  expect(peopleVerdict([user()])).toEqual({ tone: "running", bare: 0, admins: 0 })
  expect(peopleVerdict([user(), user({ role: "limited", totpEnabled: false })])).toEqual({
    tone: "notice",
    bare: 1,
    admins: 0,
  })
  expect(
    peopleVerdict([user({ totpEnabled: false }), user({ disabled: true, totpEnabled: false })]),
  ).toEqual({ tone: "warning", bare: 1, admins: 1 })
})

test("the user chips narrow by role and by what guards an account", () => {
  const users = [
    user({ id: 1 }),
    user({ id: 2, role: "limited", totpEnabled: false, lastLoginAt: undefined }),
    user({ id: 3, role: "readonly", totpEnabled: false, disabled: true }),
  ]
  const ids = (scope) => users.filter((u) => inUserScope(u, scope)).map((u) => u.id)
  expect(ids("all")).toEqual([1, 2, 3])
  expect(ids("admin")).toEqual([1])
  expect(ids("readonly")).toEqual([3])
  // A disabled account cannot be opened by its password at all.
  expect(ids("bare")).toEqual([2])
  expect(ids("never")).toEqual([2])
  expect(ids("disabled")).toEqual([3])
})

test("required two-factor warns for every enabled unenrolled account and excludes disabled accounts", () => {
  const people = [
    user(),
    user({ role: "limited", totpEnabled: false }),
    user({ role: "admin", totpEnabled: false, disabled: true }),
  ]
  expect(peopleVerdict(people, true)).toEqual({ tone: "warning", bare: 1, admins: 0 })
  expect(peopleVerdict(people, false)).toEqual({ tone: "notice", bare: 1, admins: 0 })
  expect(peopleVerdict([user()], true)).toEqual({ tone: "running", bare: 0, admins: 0 })
})
