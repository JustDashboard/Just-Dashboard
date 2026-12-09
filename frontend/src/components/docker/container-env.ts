/**
 * Names that conventionally hold a credential. The server already withholds
 * these values from anyone below system.admin; this list is what decides
 * whether an admin's copy is printed on screen or kept behind a click, so it
 * errs towards hiding — a needless extra click costs less than a key read over
 * someone's shoulder or captured in a screen share. It is the server's list
 * (`dockerx.secretEnvHints`), and the two change together:
 * `backend/internal/dockerx/testdata/credentials.json` holds both to it.
 */
export const SECRET_ENV_HINTS = [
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
const URL_PASSWORD = /([A-Za-z][A-Za-z0-9+.-]*:\/\/[^\t\n\v\f\r :/@"'`]*:)([^\t\n\v\f\r /"'`]+)@/g
const REFERENCE = /^\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$/

/**
 * Whether a value carries a URL with a password in it, whatever the
 * variable is called: REDIS_URL, a broker's address, a webhook's.
 */
export function hasUrlPassword(text: string) {
  for (const match of text.matchAll(URL_PASSWORD)) if (!REFERENCE.test(match[2])) return true
  return false
}

/*
 * Credentials on a command line and in a label, read as the server reads
 * them below system.admin (`backend/internal/dockerx/redact_command.go`):
 * the server withholds what these find from a reader below admin, and the
 * page masks the same for an admin until Reveal.
 * `backend/internal/dockerx/testdata/credentials.json` holds both to the same
 * answers, so a change here is a change there.
 *
 * A `sh -c` string is not parsed as a shell would: it is one more line read
 * the same way, word by word at whitespace and quotes, and nothing in it is
 * expanded or unescaped.
 */

/** Words in a flag's name that make its value a credential: `--password`, `--requirepass`. */
export const SECRET_FLAG_HINTS = [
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
 * file or a mode, and hiding them would hide how the program runs. A flag
 * that names where a credential is kept (`--password-file`) takes a path.
 */
export function isSecretFlag(flag: string) {
  const name = flag.replace(/^-+/, "").replace(/-/g, "_").toUpperCase()
  if (!/^[A-Z]/.test(name) || /_(FILE|PATH|DIR)$/.test(name)) return false
  return name.endsWith("PASS") || SECRET_FLAG_HINTS.some((hint) => name.includes(hint))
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

/**
 * The KEY of a `KEY=value` word: an upper-case name is a variable's, read by
 * the environment's list, so a command line never shows what Environment
 * withholds; any other is a setting's, read part by part as a label is.
 */
function isSecretArgKey(key: string) {
  return /^[A-Z_][A-Z0-9_]*$/.test(key) ? isSecretEnvKey(key) : isSecretLabel(key)
}

/** A client's short flag that takes a password, read only where the line names the client. */
export type ClientPasswordFlag = {
  programs: string[]
  flag: string
  /** `mysql -p secret` prompts, and `secret` is a database. */
  attachedOnly: boolean
  /** The value is user:password, and only the password is hidden. */
  userinfo: boolean
}

export const CLIENT_PASSWORD_FLAGS: ClientPasswordFlag[] = [
  {
    programs: [
      "mysql",
      "mysqladmin",
      "mysqldump",
      "mysqlcheck",
      "mysqlimport",
      "mysqlshow",
      "mysqlslap",
      "mysqlpump",
      "mariadb",
      "mariadb-admin",
      "mariadb-dump",
      "mariadb-check",
      "mariadb-import",
      "mariadb-show",
      "mariadb-slap",
    ],
    flag: "-p",
    attachedOnly: true,
    userinfo: false,
  },
  {
    programs: ["redis-cli", "valkey-cli", "keydb-cli"],
    flag: "-a",
    attachedOnly: false,
    userinfo: false,
  },
  { programs: ["mongo", "mongosh"], flag: "-p", attachedOnly: false, userinfo: false },
  { programs: ["sqlcmd"], flag: "-P", attachedOnly: false, userinfo: false },
  { programs: ["sshpass"], flag: "-p", attachedOnly: false, userinfo: false },
  { programs: ["curl"], flag: "-u", attachedOnly: false, userinfo: true },
]

const SPACE = "\t\n\v\f\r "
const isSpace = (c: string | undefined) => c !== undefined && c !== "" && SPACE.includes(c)
/** A flag starts a line, or follows a space, a quote, `[` or `,`. */
const isFlagLead = (c: string) => isSpace(c) || c === '"' || c === "'" || c === "[" || c === ","
/** A setting also starts a URL's query, a shell's next command, or a value after `=`. */
const isKeyLead = (c: string) => isFlagLead(c) || c === "?" || c === "&" || c === ";" || c === "="
const isNameStart = (c: string | undefined) => c !== undefined && /^[A-Za-z_]$/.test(c)
const isNameChar = (c: string | undefined) => c !== undefined && /^[A-Za-z0-9_.-]$/.test(c)

/** The clients a line names, by each word's last path part. */
export function clientsIn(text: string): ClientPasswordFlag[] {
  const words = text.split(/[\t\n\v\f\r "'`;&|()]+/).filter(Boolean)
  const bases = new Set(words.map((word) => word.slice(word.lastIndexOf("/") + 1)))
  return CLIENT_PASSWORD_FLAGS.filter((entry) => entry.programs.some((name) => bases.has(name)))
}

/**
 * Where a value starting at v ends: a withheld value whole, a quoted one at
 * its closing quote, a bare one at whitespace, a quote, a comma, `]` or one
 * of stops; -1 where there is none.
 */
function valueEnd(text: string, v: number, mask: string, stops: string) {
  if (v >= text.length) return -1
  for (const whole of [mask, REDACTED_ENV_VALUE])
    if (text.startsWith(whole, v)) return v + whole.length
  if (text[v] === '"' || text[v] === "'") {
    const closing = text.indexOf(text[v], v + 1)
    return closing < 0 ? -1 : closing + 1
  }
  let end = v
  while (end < text.length && !isSpace(text[end]) && !`"',]${stops}`.includes(text[end])) end++
  return end > v ? end : -1
}

/** A value with its credential masked; undefined for a withheld, empty or referenced one. */
function hidden(value: string, mask: string, userinfo: boolean) {
  let quote = ""
  let inner = value
  if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
    quote = value[0]
    inner = value.slice(1, -1)
  }
  let head = ""
  if (userinfo) {
    const colon = inner.indexOf(":")
    if (colon < 0) return undefined
    head = inner.slice(0, colon + 1)
    inner = inner.slice(colon + 1)
  }
  if (inner === "" || inner === mask || inner === REDACTED_ENV_VALUE || REFERENCE.test(inner))
    return undefined
  return `${quote}${head}${mask}${quote}`
}

/** `"-a", "x"`: the quote that opened the word at i closes it, and what follows is not its value. */
const closesLead = (text: string, i: number, v: number) =>
  i > 0 &&
  v < text.length &&
  (text[i - 1] === '"' || text[i - 1] === "'") &&
  text[v] === text[i - 1]

/** The one pass over a line, after its URLs: client flags, flags, settings. */
function scanLine(text: string, mask: string, clients: ClientPasswordFlag[]) {
  let out = ""
  let copied = 0
  let masked = 0
  const replace = (from: number, to: number, userinfo: boolean) => {
    const value = hidden(text.slice(from, to), mask, userinfo)
    if (value === undefined) return
    out += text.slice(copied, from) + value
    copied = to
    masked++
  }
  const client = (i: number) => {
    for (const entry of clients) {
      if (!text.startsWith(entry.flag, i)) continue
      const rest = i + entry.flag.length
      let v = rest
      if (closesLead(text, i, rest)) continue
      if (rest >= text.length || isSpace(text[rest])) {
        if (entry.attachedOnly) continue
        while (v < text.length && isSpace(text[v])) v++
        if (v >= text.length || text[v] === "-") continue
      }
      const end = valueEnd(text, v, mask, "")
      if (end < 0) continue
      const value = text.slice(v, end)
      if (entry.userinfo && hidden(value, mask, true) === undefined && !value.includes(":"))
        continue
      replace(v, end, entry.userinfo)
      return end
    }
    return -1
  }
  const flag = (i: number) => {
    let j = i + 1
    if (text[j] === "-") j++
    if (!/^[A-Za-z]$/.test(text[j] ?? "")) return -1
    while (isNameChar(text[j])) j++
    if (j >= text.length) return -1
    let v = j + 1
    if (isSpace(text[j])) while (isSpace(text[v])) v++
    else if (text[j] !== "=") return -1
    if (v >= text.length || text[v] === "-" || closesLead(text, i, v)) return -1
    const end = valueEnd(text, v, mask, "")
    if (end < 0) return -1
    // A flag that takes no credential consumes only its name, so its value
    // is read in turn (`--env TOKEN=…`).
    if (!isSecretFlag(text.slice(i, j))) return j
    replace(v, end, false)
    return end
  }
  const setting = (i: number) => {
    let j = i
    while (isNameChar(text[j])) j++
    if (text[j] !== "=" || closesLead(text, i, j + 1)) return -1
    // In a URL's query the value ends where the next one starts.
    const stops = text[i - 1] === "?" || text[i - 1] === "&" ? "&#" : ""
    const end = valueEnd(text, j + 1, mask, stops)
    if (end < 0) return -1
    if (!isSecretArgKey(text.slice(i, j))) return j + 1
    replace(j + 1, end, false)
    return end
  }
  let consumed = 0
  for (let i = 0; i < text.length;) {
    let next = -1
    const lead = i === 0 || i - 1 >= consumed
    if (lead && text[i] === "-" && (i === 0 || isFlagLead(text[i - 1]))) {
      next = client(i)
      if (next < 0) next = flag(i)
    } else if (lead && isNameStart(text[i]) && (i === 0 || isKeyLead(text[i - 1]))) {
      next = setting(i)
    }
    if (next < 0) {
      i++
      continue
    }
    i = next
    consumed = next
  }
  return { text: masked ? out + text.slice(copied) : text, masked }
}

/**
 * A command line, a list item or a label's value with its credentials
 * masked: a URL's password, the value of a flag that takes one, a
 * `KEY=value` under a credential's name and a named client's password flag.
 * What it masked is counted, for the Reveal that puts them back; what the
 * server already withheld is not. `clients` are those named elsewhere (the
 * other words of the same argv).
 */
export function maskCredentials(
  text: string,
  mask: string,
  clients: ClientPasswordFlag[] = [],
): { text: string; masked: number } {
  let masked = 0
  const urls = text.replace(URL_PASSWORD, (whole, head: string, password: string) => {
    if (password === mask || REFERENCE.test(password)) return whole
    masked++
    return `${head}${mask}@`
  })
  const read = scanLine(urls, mask, [...clientsIn(urls), ...clients])
  return { text: read.text, masked: masked + read.masked }
}

/**
 * A command's words with their credentials masked: each word as
 * `maskCredentials` reads it, and a word standing alone after a flag that
 * takes a credential (`["--requirepass", "value"]`) or after a named client's
 * password flag (`["redis-cli", "-a", "value"]`).
 */
export function maskWords(words: string[], mask: string): { words: string[]; masked: number } {
  const clients = clientsIn(words.join(" "))
  let masked = 0
  const out = words.map((word, index) => {
    const before = words[index - 1]
    if (before !== undefined && !word.startsWith("-")) {
      if (before.startsWith("-") && !before.includes("=") && isSecretFlag(before)) {
        const value = hidden(word, mask, false)
        if (value === undefined) return word
        masked++
        return value
      }
      const entry = clients.find((each) => before === each.flag && !each.attachedOnly)
      const value = entry && hidden(word, mask, entry.userinfo)
      if (value !== undefined) {
        masked++
        return value
      }
    }
    const read = maskCredentials(word, mask, clients)
    masked += read.masked
    return read.text
  })
  return { words: out, masked }
}

/**
 * A label's value masked: all of it when its name says it is a credential,
 * otherwise read as a line. What the server withheld is left and not counted.
 */
export function maskLabelValue(
  name: string,
  value: string,
  mask: string,
): { text: string; masked: number } {
  if (value === "" || value === mask || value === REDACTED_ENV_VALUE)
    return { text: value, masked: 0 }
  if (isSecretLabel(name)) return { text: mask, masked: 1 }
  return maskCredentials(value, mask)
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
