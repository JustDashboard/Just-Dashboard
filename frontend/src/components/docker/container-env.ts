/**
 * Names that conventionally hold a credential. The server already withholds
 * these values from anyone below system.admin; this list is what decides
 * whether an admin's copy is printed on screen or kept behind a click, so it
 * errs towards hiding — a needless extra click costs less than a key read over
 * someone's shoulder or captured in a screen share. It is the server's list
 * (`dockerx.secretEnvHints`), and the two change together.
 */
const SECRET_ENV_HINTS = [
  "SECRET",
  "PASSWORD",
  "PASSWD",
  "TOKEN",
  "CREDENTIAL",
  "PRIVATE",
  "SALT",
  "SIGNATURE",
  "CIPHER",
  "APIKEY",
  "API_KEY",
  "AUTH",
  "DSN",
  "_KEY",
  "KEY_",
  "MASTER_KEY",
  "ACCESS",
  "SESSION",
  // A connection string carries the password inside it, so the variable name
  // gives no hint that the value is a credential — DATABASE_URL is the single
  // most common way a password ends up on somebody's screen.
  "JWT",
  "DATABASE_URL",
  "DB_URL",
  "CONNECTION_STRING",
  "_URI",
  "WEBHOOK",
]

export function isSecretEnvKey(name: string) {
  const upper = name.toUpperCase()
  return upper === "KEY" || SECRET_ENV_HINTS.some((hint) => upper.includes(hint))
}

/** What the server sends in place of a credential to a reader below system.admin. */
export const REDACTED_ENV_VALUE = "••• hidden"

/** What stands for a credential's value on screen and in a copy, whatever its length. */
export const ENV_MASK = "•".repeat(10)

export type EnvRow = {
  /** The line as inspect sent it, unique within the environment. */
  line: string
  name: string
  value: string
  /** Kept behind a reveal: the name says it is a credential. */
  secret: boolean
  /** The server withheld the value: there is nothing to reveal or copy. */
  withheld: boolean
}

function rowOf(line: string): EnvRow {
  const eq = line.indexOf("=")
  const name = eq === -1 ? line : line.slice(0, eq)
  const value = eq === -1 ? "" : line.slice(eq + 1)
  const secret = isSecretEnvKey(name)
  return { line, name, value, secret, withheld: secret && value === REDACTED_ENV_VALUE }
}

/**
 * A container's environment in two: what it was given, and what its image
 * already set to the same value (`imageEnv`, names from the inspect handler).
 * The first is what a reader comes to check; the second is PATH, LANG and the
 * runtime's version, true of every container from the image. Without the
 * server's split every variable is the container's own.
 */
export function envGroups(env: string[], imageEnv?: string[]) {
  const inherited = new Set(imageEnv ?? [])
  const own: EnvRow[] = []
  const image: EnvRow[] = []
  for (const line of env) {
    const row = rowOf(line)
    if (inherited.has(row.name)) image.push(row)
    else own.push(row)
  }
  return { own, image }
}

/**
 * Whether a row answers the filter. A masked value is not searched: matching
 * on it would say what it contains, a character at a time. Revealed, it is on
 * screen already and is searched like any other.
 */
export function envMatches(row: EnvRow, needle: string, revealed: boolean) {
  if (!needle) return true
  const lower = needle.toLowerCase()
  if (row.name.toLowerCase().includes(lower)) return true
  if (row.secret && (!revealed || row.withheld)) return false
  return row.value.toLowerCase().includes(lower)
}

/** A value as a `.env` line takes it: bare when it can be, double-quoted when not. */
function dotenvValue(value: string) {
  if (value === "" || /^[\w@%+=:,./-]+$/.test(value)) return value
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`
}

/**
 * The rows as a `.env` file. A credential not revealed on screen is not
 * revealed in the copy either: its line keeps the mask, so pasting the file
 * into a chat or a ticket hands over no key that the screen did not show.
 */
export function dotenv(rows: EnvRow[], revealed: (name: string) => boolean) {
  return rows
    .map((row) =>
      row.secret && (row.withheld || !revealed(row.name))
        ? `${row.name}=${ENV_MASK}`
        : `${row.name}=${dotenvValue(row.value)}`,
    )
    .join("\n")
    .concat(rows.length > 0 ? "\n" : "")
}
