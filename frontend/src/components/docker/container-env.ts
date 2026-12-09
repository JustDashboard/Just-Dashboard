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

/**
 * A URL's password, `scheme://user:password@host`. The password runs to the
 * last `@` before the path, since an unencoded `@` in a password is common.
 * A bare `$VAR` or `${VAR}` there is a reference to somewhere else, not the
 * password, and is left as written.
 */
const URL_PASSWORD = /([a-z][a-z0-9+.-]*:\/\/[^\s:/@"'`]*:)([^\s/"'`]+)(@)/gi
const REFERENCE = /^\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$/

/**
 * Whether a value carries a URL with a password in it, whatever the
 * variable is called: REDIS_URL, a broker's address, a webhook's.
 */
export function hasUrlPassword(text: string) {
  for (const match of text.matchAll(URL_PASSWORD)) if (!REFERENCE.test(match[2])) return true
  return false
}

/** Names on a command line that take a credential as their value: `--password`, `--requirepass`. */
const SECRET_FLAG_HINTS = [
  "PASSWORD",
  "PASSWD",
  "SECRET",
  "TOKEN",
  "APIKEY",
  "API_KEY",
  "ACCESS_KEY",
  "PRIVATE_KEY",
  "CREDENTIAL",
  "MASTERAUTH",
]

/**
 * Whether a command-line flag takes a credential. Narrower than the
 * environment's list: `--access-log`, `--auth-mode` and `--key-file` name a
 * file or a mode, and hiding them would hide how the program runs.
 */
export function isSecretFlag(flag: string) {
  const name = flag.replace(/^-+/, "").replace(/-/g, "_").toUpperCase()
  if (!/^[A-Z]/.test(name)) return false
  return /PASS$/.test(name) || SECRET_FLAG_HINTS.some((hint) => name.includes(hint))
}

/** `--flag=value` and `--flag value`, as a word or inside a shell line; a quoted value whole. */
const FLAG_VALUE = /(^|[\s"'[,])(--?[A-Za-z][\w.-]*)(=|\s+)(?!-)("[^"]*"|'[^']*'|[^\s"',\]]+)/g
/** A flag and its value as two quoted items of a list: `"--requirepass", "value"`. */
const FLAG_ITEM = /(["'])(--?[A-Za-z][\w.-]*)\1(\s*,\s*)(["'])([^"']*)\4/g

/**
 * A command line, a list item or a label with its credentials masked: a
 * URL's password, and the value of a flag that takes one. What it masked is
 * counted, for the Reveal that puts them back.
 */
export function maskCredentials(text: string, mask: string): { text: string; masked: number } {
  let masked = 0
  const out = text
    .replace(URL_PASSWORD, (whole, head: string, password: string, at: string) => {
      if (REFERENCE.test(password)) return whole
      masked++
      return `${head}${mask}${at}`
    })
    .replace(FLAG_VALUE, (whole, lead: string, flag: string, joint: string, value: string) => {
      if (!isSecretFlag(flag) || value === mask || REFERENCE.test(value)) return whole
      masked++
      const quote = /^["']/.test(value) ? value[0] : ""
      return `${lead}${flag}${joint}${quote}${mask}${quote}`
    })
    .replace(FLAG_ITEM, (whole, q: string, flag: string, comma: string, q2: string, value) => {
      if (!isSecretFlag(flag) || value === mask || REFERENCE.test(value)) return whole
      masked++
      return `${q}${flag}${q}${comma}${q2}${mask}${q2}`
    })
  return { text: out, masked }
}

/**
 * A command's words with their credentials masked: each word as
 * `maskCredentials` reads it, and the word after a flag that takes a
 * credential and stands alone (`["--requirepass", "value"]`).
 */
export function maskWords(words: string[], mask: string): { words: string[]; masked: number } {
  let masked = 0
  const out = words.map((word, index) => {
    const before = words[index - 1]
    if (
      before !== undefined &&
      !before.includes("=") &&
      isSecretFlag(before) &&
      /^-/.test(before) &&
      !word.startsWith("-") &&
      !REFERENCE.test(word)
    ) {
      masked++
      return mask
    }
    const read = maskCredentials(word, mask)
    masked += read.masked
    return read.text
  })
  return { words: out, masked }
}

/**
 * Whether a label holds a credential: one of its dotted parts is a flag's
 * credential word, or Traefik's basic or digest auth users. Labels are named
 * by namespace, so the environment's broad list would hide
 * `org.opencontainers.image.authors` for its AUTH.
 */
export function isSecretLabel(name: string) {
  return name
    .split(".")
    .some((part) => /^(basic|digest)auth$/i.test(part) || (part !== "" && isSecretFlag(part)))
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
  /** Kept behind a reveal: its name, or a URL's password in its value, says it is a credential. */
  secret: boolean
  /** The server withheld the value: there is nothing to reveal or copy. */
  withheld: boolean
}

function rowOf(line: string): EnvRow {
  const eq = line.indexOf("=")
  const name = eq === -1 ? line : line.slice(0, eq)
  const value = eq === -1 ? "" : line.slice(eq + 1)
  // Whatever the server withheld is a credential to it, so it is one here.
  const withheld = value === REDACTED_ENV_VALUE
  const secret = withheld || isSecretEnvKey(name) || hasUrlPassword(value)
  return { line, name, value, secret, withheld }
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

/**
 * A value as a `.env` line takes it, read back as it was by compose and the
 * dotenv readers: bare when nothing in it is special, single-quoted (taken
 * literally, `$` included) when it holds no quote or line break, and
 * double-quoted with `\\`, `"`, `$` and line breaks escaped otherwise.
 */
function dotenvValue(value: string) {
  if (value === "" || /^[\w@%+=:,./-]+$/.test(value)) return value
  if (!/['\n\r]/.test(value)) return `'${value}'`
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
  return `"${escaped}"`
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
