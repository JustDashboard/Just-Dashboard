import type { ApiToken, DashboardUser, Role, SessionInfo } from "@/lib/types"

/**
 * The account pages' reads, kept apart from what draws them so each one is a
 * fact a test can pin: whether a session is open right now, what proved it,
 * which keys still open a door, which accounts a password alone opens.
 */

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

/**
 * How recently a session has to have been seen to be "active now". The
 * server moves `lastSeenAt` at most every thirty seconds, and an open tab
 * polls well inside that, so two minutes is a tab that is open rather than
 * one that was.
 */
export const ACTIVE_MS = 2 * MINUTE

/** How close an expiry has to be before a key's state says so in amber. */
export const EXPIRING_MS = 14 * DAY

export function activeNow(session: Pick<SessionInfo, "lastSeenAt">, now: number) {
  return now - new Date(session.lastSeenAt).getTime() < ACTIVE_MS
}

/**
 * What let a session in. A session still owing its code reached nothing but
 * the 2FA routes, and one let in on a password alone is the one an operator
 * of a root-equivalent panel wants to see first.
 */
export type Guard = "code" | "recovery" | "password" | "passkey" | "hub" | "pending" | "unknown"

/** What let a session in, as the words a row says it in. */
export const GUARD_WORDS: Record<Guard, string> = {
  code: "authenticator code",
  recovery: "recovery code",
  password: "password only",
  passkey: "passkey",
  hub: "through Just Hub",
  pending: "owes a code",
  unknown: "method not recorded",
}

export function sessionGuard(session: Pick<SessionInfo, "authMethod" | "twoFactorPassed">): Guard {
  if (!session.twoFactorPassed) return "pending"
  switch (session.authMethod) {
    case "totp":
    case "passkey+totp":
      return "code"
    case "recovery":
    case "passkey+recovery":
      return "recovery"
    case "password":
      return "password"
    // A passkey verifies its user (a PIN or a fingerprint) and cannot be
    // phished, so it is not counted with a password alone.
    case "passkey":
      return "passkey"
    // Opened by a ticket from Just Hub, whose own authenticator code stood in
    // for this server's (hub-link-protocol §9.1). Not a password alone: a
    // second factor was proved, just not here.
    case "hub":
      return "hub"
    default:
      return "unknown"
  }
}

/** The credential and the second-factor check are independent, including after a passkey. */
export function factorLabel(
  session: Pick<SessionInfo, "authMethod" | "twoFactorPassed" | "hubUser">,
) {
  if (!session.twoFactorPassed) {
    const method =
      session.authMethod === "passkey"
        ? "passkey"
        : session.authMethod === "password"
          ? "password"
          : "authentication method not recorded"
    return `${method} · second factor pending`
  }
  switch (session.authMethod) {
    case "password":
      return "password only"
    case "totp":
      return "password and authenticator code"
    case "recovery":
      return "password and recovery code"
    case "passkey":
      return "passkey"
    case "passkey+totp":
      return "passkey and authenticator code"
    case "passkey+recovery":
      return "passkey and recovery code"
    case "hub":
      // "by hub user", as the grants on Settings → Hub say it: "as" would read as the account.
      return session.hubUser
        ? `signed in through Just Hub by hub user ${session.hubUser}`
        : "signed in through Just Hub"
    default:
      return "authentication method not recorded"
  }
}

export function expired(token: Pick<ApiToken, "expiresAt">, now: number) {
  return Boolean(token.expiresAt && new Date(token.expiresAt).getTime() < now)
}

/** Called within the last week — the keys something is actually using. */
export function usedThisWeek(token: Pick<ApiToken, "lastUsedAt">, now: number) {
  return Boolean(token.lastUsedAt && now - new Date(token.lastUsedAt).getTime() < 7 * DAY)
}

export function expiringSoon(token: Pick<ApiToken, "expiresAt" | "revoked">, now: number) {
  if (!token.expiresAt || token.revoked || expired(token, now)) return false
  return new Date(token.expiresAt).getTime() - now < EXPIRING_MS
}

/** The keys that would still open a door right now. */
export function usableKeys<T extends Pick<ApiToken, "revoked" | "expiresAt">>(
  tokens: T[],
  now: number,
) {
  return tokens.filter((k) => !k.revoked && !expired(k, now))
}

/** The narrowings over the keys list, each a question asked of a list of credentials. */
export type KeyScope = "all" | "week" | "unused" | "expiring"

export function inKeyScope(
  token: Pick<ApiToken, "lastUsedAt" | "expiresAt" | "revoked">,
  scope: KeyScope,
  now: number,
) {
  switch (scope) {
    case "week":
      return usedThisWeek(token, now)
    case "unused":
      return !token.lastUsedAt
    case "expiring":
      return expiringSoon(token, now)
    default:
      return true
  }
}

/** The roles from the one that holds everything down, the order every list of them takes. */
export const ROLES: Role[] = ["admin", "limited", "readonly"]

export function neverSignedIn(user: Pick<DashboardUser, "lastLoginAt">) {
  return !user.lastLoginAt
}

/** The narrowings over the accounts: a role, or a question asked of all of them. */
export type UserScope = "all" | Role | "bare" | "never" | "disabled"

/** The enabled accounts without an authenticator, regardless of the install policy. */
export function unenrolled(user: Pick<DashboardUser, "totpEnabled" | "disabled">) {
  return !user.disabled && !user.totpEnabled
}

export function inUserScope(
  user: Pick<DashboardUser, "role" | "totpEnabled" | "disabled" | "lastLoginAt">,
  scope: UserScope,
) {
  switch (scope) {
    case "all":
      return true
    case "bare":
      return unenrolled(user)
    case "never":
      return neverSignedIn(user)
    case "disabled":
      return user.disabled
    default:
      return user.role === scope
  }
}

/**
 * The users page counts missing authenticators, including administrators.
 * With required two-factor every missing authenticator blocks sign-in;
 * otherwise the warning highlights administrators reachable with a password.
 */
export function peopleVerdict(
  users: Pick<DashboardUser, "role" | "totpEnabled" | "disabled">[],
  require2fa = false,
): {
  tone: "warning" | "notice" | "running"
  bare: number
  admins: number
} {
  const bare = users.filter(unenrolled)
  const admins = bare.filter((u) => u.role === "admin").length
  if (bare.length === 0) return { tone: "running", bare: 0, admins: 0 }
  return { tone: require2fa || admins > 0 ? "warning" : "notice", bare: bare.length, admins }
}
