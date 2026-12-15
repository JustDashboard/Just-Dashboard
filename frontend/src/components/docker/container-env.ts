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

/**
 * A name ending PASS (RABBITMQ_DEFAULT_PASS) or _PWD (MYSQL_PWD) is one too;
 * PWD and OLDPWD, the shell's working directory, are not.
 */
export function isSecretEnvKey(name: string) {
  const upper = name.toUpperCase()
  return (
    upper === "KEY" ||
    upper.endsWith("PASS") ||
    upper.endsWith("_PWD") ||
    SECRET_ENV_HINTS.some((hint) => upper.includes(hint))
  )
}

/**
 * Whether a variable holds a credential: by its name, or by what its value
 * carries whatever the variable is called, read as a command line is
 * (`maskCredentials`): a URL's password, `REDIS_ARGS=--requirepass x`,
 * `JAVA_OPTS=-D…Password=x`. The server's rule (`dockerx.IsSecretEnv`).
 */
export function isSecretEnv(name: string, value: string) {
  return isSecretEnvKey(name) || maskCredentials(value, REDACTED_ENV_VALUE).masked > 0
}

/** A command line's whitespace, spelled out as the server's (`dockerx.commandSpace`). */
const SPACE = "\t\n\v\f\r "
const isSpace = (c: string | undefined) => c !== undefined && c !== "" && SPACE.includes(c)

/** A value that only names a variable (`$DB_PASSWORD`, `${DB_PASSWORD}`): where a password is kept, not what it is. */
const REFERENCE = /^\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$/

/*
 * A URL's password, as the server reads one (`dockerx.urlPasswords`): in
 * scheme://user:password@host, and in user:password@host written without a
 * scheme, as a Go MySQL DSN (app:pw@tcp(db:3306)/app) or a proxy setting
 * (--proxy=user:pass@proxy:3128) has it.
 *
 * A value is read a word at a time, a word running to whitespace. In a word,
 * the password runs from the ":" after the user to the word's last "@", since
 * a password is often not encoded: an "@", a "/", a quote, a "#" stays inside
 * it, and so does an "@" in the user (Azure's user@server). Of the places a
 * password could start, the earliest is taken:
 *
 *   - after a scheme's "://", the user runs to the first ":" and has no "/";
 *   - without a scheme, the user starts the word or follows one of =,;"'(,
 *     or a "//" that does (a UNC path's //user:password@server/share), and
 *     holds none of :/@"'=,;(); a "//" after its ":" is a URL's authority,
 *     mailto:, sip: and the like name an address, and one letter before
 *     ":\" or ":/" is a Windows drive (`C:\app\node_modules\@types`).
 *
 * A word whose last "@" is an image's digest's holds no password, nor does an
 * empty one, one already withheld, or a reference. Linear in the length.
 */
const NOT_CREDENTIALS = ["mailto", "sip", "sips", "xmpp", "im", "pres", "tel"]
const DIGEST_ALGORITHMS = ["sha256:", "sha384:", "sha512:"]
const isLetter = (c: string) => (c >= "A" && c <= "Z") || (c >= "a" && c <= "z")

function isPasswordText(password: string, mask: string) {
  return (
    password !== "" &&
    password !== mask &&
    password !== REDACTED_ENV_VALUE &&
    !REFERENCE.test(password)
  )
}

/** Whether word[0:end] ends in a scheme: letters, digits, `+`, `.` and `-`, one of them a letter. */
function hasScheme(word: string, end: number) {
  for (let i = end - 1; i >= 0; i--) {
    const c = word[i]
    if (isLetter(c)) return true
    if (!((c >= "0" && c <= "9") || c === "+" || c === "." || c === "-")) return false
  }
  return false
}

/** Where the password after a scheme's `://` starts, for the first scheme before `at` that has one; -1 if none. */
function schemePassword(word: string, at: number, mask: string) {
  for (let i = 0; i < at;) {
    const k = word.indexOf("://", i)
    if (k < 0 || k + 3 > at) return -1
    const authority = k + 3
    i = authority
    if (!hasScheme(word, k)) continue
    const colon = word.indexOf(":", authority)
    // Every later "://" has a ":" of its own.
    if (colon < 0 || colon >= at) return -1
    if (word.slice(authority, colon).includes("/")) continue
    if (isPasswordText(word.slice(colon + 1, at), mask)) return colon + 1
  }
  return -1
}

/** Whether word[u:colon] is a Windows drive's letter: one ASCII letter, and a path's `\` or `/` after the colon. */
const isDrive = (word: string, u: number, colon: number) =>
  colon - u === 1 && isLetter(word[u]) && (word[colon + 1] === "\\" || word[colon + 1] === "/")

const isNotUserChar = (c: string) => isSpace(c) || ":/@\"'=,;()".includes(c)
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase())

/** Where the password in one word starts and ends. */
function wordPassword(word: string, mask: string): [number, number] | undefined {
  const at = word.lastIndexOf("@")
  if (at < 0 || DIGEST_ALGORITHMS.some((algorithm) => word.startsWith(algorithm, at + 1)))
    return undefined
  let from = schemePassword(word, at, mask)
  for (let u = 0; u < at; u++) {
    if (from >= 0 && u >= from) break
    if (u > 0 && !`=,;"'(`.includes(word[u - 1])) continue
    // A UNC path (//user:password@server/share) or a URL without its scheme: the user follows the "//".
    const user = u + 2 <= at && word.startsWith("//", u) ? u + 2 : u
    let colon = user
    while (colon < at && !isNotUserChar(word[colon])) colon++
    if (
      colon === user ||
      word[colon] !== ":" ||
      word.startsWith("//", colon + 1) ||
      isDrive(word, user, colon) ||
      NOT_CREDENTIALS.includes(asciiLower(word.slice(user, colon))) ||
      !isPasswordText(word.slice(colon + 1, at), mask)
    )
      continue
    // The first that reads is the earliest of its kind.
    if (from < 0 || colon + 1 < from) from = colon + 1
    break
  }
  return from < 0 ? undefined : [from, at]
}

/** The passwords in text as [start, end) offsets, in order, one at most for each word. */
export function urlPasswords(text: string, mask: string): [number, number][] {
  if (!text.includes("@")) return []
  const spans: [number, number][] = []
  for (let i = 0; i < text.length;) {
    while (i < text.length && isSpace(text[i])) i++
    const start = i
    while (i < text.length && !isSpace(text[i])) i++
    const found = wordPassword(text.slice(start, i), mask)
    if (found) spans.push([start + found[0], start + found[1]])
  }
  return spans
}

/** Whether a value carries a URL's password, or user:password@host without a scheme. */
export function hasUrlPassword(text: string) {
  return urlPasswords(text, REDACTED_ENV_VALUE).length > 0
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
  "BEARER",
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

/**
 * A flag starts a line, or follows a space, a quote, `[` or `,`, or the `=`
 * of a setting that takes no credential, whose value is read in turn
 * (`JAVA_OPTS=-Dspring.datasource.password=…`).
 */
const isFlagLead = (c: string) =>
  isSpace(c) || c === '"' || c === "'" || c === "[" || c === "," || c === "="
/** A setting also starts a URL's query, a shell's next command or a JSON object. */
const isKeyLead = (c: string) => isFlagLead(c) || c === "?" || c === "&" || c === ";" || c === "{"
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
 * its closing quote (past a backslashed one inside double quotes, `"a\"b"`),
 * one quoted inside a shell's string (`\"…\"`) at the next such quote, a
 * bare one at whitespace, a quote, a comma, `]` or one of stops; -1 where
 * there is none.
 */
function valueEnd(text: string, v: number, mask: string, stops: string) {
  if (v >= text.length) return -1
  for (const whole of [mask, REDACTED_ENV_VALUE])
    if (text.startsWith(whole, v)) return v + whole.length
  if (text[v] === "\\" && (text[v + 1] === '"' || text[v + 1] === "'")) {
    const closing = text.indexOf(text.slice(v, v + 2), v + 2)
    return closing < 0 ? -1 : closing + 2
  }
  if (text[v] === '"' || text[v] === "'") {
    for (let e = v + 1; e < text.length; e++) {
      if (text[e] === "\\" && text[v] === '"') e++
      else if (text[e] === text[v]) return e + 1
    }
    return -1
  }
  let end = v
  while (end < text.length && !isSpace(text[end]) && !`"',]${stops}`.includes(text[end])) end++
  return end > v ? end : -1
}

/** A value with its credential masked; undefined for a withheld, empty or referenced one. */
function hidden(value: string, mask: string, userinfo: boolean) {
  let quote = ""
  let inner = value
  const escaped = value.slice(0, 2)
  if (value.length >= 4 && (escaped === '\\"' || escaped === "\\'") && value.endsWith(escaped)) {
    quote = escaped
    inner = value.slice(2, -2)
  } else if (
    value.length >= 2 &&
    (value[0] === '"' || value[0] === "'") &&
    value.at(-1) === value[0]
  ) {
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

/** Headers whose whole value is a credential: a scheme and its token, or a session's cookies. */
const CREDENTIAL_HEADERS = ["authorization", "proxy-authorization", "cookie"]
/** Words an Authorization value starts with, shown as they are: the credential follows. */
const AUTH_SCHEMES = ["basic", "bearer", "digest", "token", "negotiate", "ntlm", "bot", "apikey"]
const isCredentialHeader = (name: string) => CREDENTIAL_HEADERS.includes(asciiLower(name))
/** A field's name, read as a setting's, and `auth`, which a registry's config.json keys its user:password by. */
const isSecretFieldKey = (name: string) => isSecretArgKey(name) || asciiLower(name) === "auth"
/** A word that may be an Authorization scheme, followed by its credential. */
const isSchemeWord = (word: string) => /^[A-Za-z]{1,20}$/.test(word)

/** Where the credential starts in an Authorization value that names its scheme (`Bearer …`), or 0. */
function schemeEnd(value: string) {
  let w = 0
  while (w < value.length && isLetter(value[w])) w++
  if (w === 0 || w >= value.length || !AUTH_SCHEMES.includes(asciiLower(value.slice(0, w))))
    return 0
  let v = w
  while (value[v] === " " || value[v] === "\t") v++
  return v === w || v >= value.length ? 0 : v
}

/**
 * The credential of a header whose value starts at v: up to the quote that
 * opened the header (`-H "Cookie: a=1; b=2"`), or else a word, with the
 * credential after a scheme (`Authorization: Bearer …`) and a cookie's next
 * pairs (`a=1; b=2`) read on. A named scheme stays shown.
 */
function headerValue(text: string, v: number, quote: string, mask: string) {
  let end = -1
  if (quote !== "") {
    const closing = text.indexOf(quote, v)
    if (closing > v) end = closing
  }
  if (end < 0) {
    end = valueEnd(text, v, mask, "")
    if (end < 0) return undefined
    for (let first = true; end < text.length && isSpace(text[end]); first = false) {
      if (text[end - 1] !== ";" && !(first && isSchemeWord(text.slice(v, end)))) break
      let w = end
      while (text[w] === " " || text[w] === "\t") w++
      const next = valueEnd(text, w, mask, "")
      if (next < 0) break
      end = next
    }
  }
  const from = v + schemeEnd(text.slice(v, end))
  return from < end ? ([from, end] as const) : undefined
}

/**
 * `name: value` at i, the name ending at j: a header given to a client
 * (`-H "Authorization: Bearer …"`, `X-Api-Key: …`), a JSON or YAML field
 * (`{"password":"…"}`, `password: …`). What it consumed and the span to
 * mask, or next -1. A name neither quoted nor followed by a space is not a
 * field's (`secret:latest`, `cookie:1.0`), unless it is a credential
 * header's that starts its word or a flag's value
 * (`--header=Authorization:Bearer …`).
 */
function fieldAt(text: string, i: number, j: number, mask: string) {
  const quote = text[i - 1] === '"' || text[i - 1] === "'" ? text[i - 1] : ""
  let k = j
  if (quote !== "" && text[k] === quote)
    k++ // "password":
  else if (quote !== "" && text[i - 2] === "\\" && text.startsWith(`\\${quote}`, k)) k += 2
  const opened = quote !== "" && k === j // -H "Authorization: …"
  if (text[k] !== ":") return { next: -1 }
  const name = text.slice(i, j)
  const header = isCredentialHeader(name)
  let v = k + 1
  while (text[v] === " " || text[v] === "\t") v++
  if (v === k + 1 && quote === "" && !(header && (i === 0 || text[i - 1] === "=")))
    return { next: -1 }
  if (v >= text.length || (!header && !isSecretFieldKey(name))) return { next: k }
  if (header) {
    const span = headerValue(text, v, opened ? quote : "", mask)
    return span ? { next: span[1], span } : { next: k }
  }
  // A bare value ends at the "}" closing its object, not a reference's.
  const end = valueEnd(text, v, mask, text.startsWith("${", v) ? "" : "}")
  return end < 0 ? { next: k } : { next: end, span: [v, end] as const }
}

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
    // After a space a "-" is the next flag (`--password --verbose`); after
    // "=" it is the value's (`--password=-x`).
    if (v >= text.length || (text[v] === "-" && text[j] !== "=") || closesLead(text, i, v))
      return -1
    // A flag that takes no credential consumes only its name, so its value
    // is read in turn (`--env TOKEN=…`), and is not scanned for an end first:
    // a line of such flags is read once, not once for each of them.
    if (!isSecretFlag(text.slice(i, j))) return j
    const end = valueEnd(text, v, mask, "")
    if (end < 0) return -1
    replace(v, end, false)
    return end
  }
  const setting = (i: number) => {
    let j = i
    while (isNameChar(text[j])) j++
    if (j >= text.length) return -1
    if (text[j] !== "=") {
      const field = fieldAt(text, i, j, mask)
      if (field.span) replace(field.span[0], field.span[1], false)
      return field.next
    }
    if (closesLead(text, i, j + 1)) return -1
    if (isCredentialHeader(text.slice(i, j))) {
      // `authorization=Bearer …`
      const span = headerValue(text, j + 1, "", mask)
      if (!span) return -1
      replace(span[0], span[1], false)
      return span[1]
    }
    // A KEY that names no credential consumes only its name, as a flag does,
    // so its value is read in turn and `a=a=a=…` is read once.
    if (!isSecretArgKey(text.slice(i, j))) return j
    // In a URL's query the value ends where the next one starts.
    const stops = text[i - 1] === "?" || text[i - 1] === "&" ? "&#" : ""
    const end = valueEnd(text, j + 1, mask, stops)
    if (end < 0) return -1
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
  let urls = text
  const spans = urlPasswords(text, mask)
  if (spans.length > 0) {
    let out = ""
    let copied = 0
    for (const [from, to] of spans) {
      out += text.slice(copied, from) + mask
      copied = to
      masked++
    }
    urls = out + text.slice(copied)
  }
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
 * One argv the Engine keeps in parts — an entrypoint and the command after
 * it, a program and its arguments — read as the one argv it runs as
 * (`dockerx.MaskCommandParts`): a client one part names
 * (`ENTRYPOINT ["redis-cli"]`) and its password in the other are read as
 * they run. Each part comes back as long as it came.
 */
export function maskParts(parts: string[][], mask: string): { parts: string[][]; masked: number } {
  const read = maskWords(parts.flat(), mask)
  let at = 0
  return {
    parts: parts.map((part) => {
      const out = read.words.slice(at, at + part.length)
      at += part.length
      return out
    }),
    masked: read.masked,
  }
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
  /** Kept behind a reveal: its name, or what its value carries, says it is a credential (`isSecretEnv`). */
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
  const secret = withheld || isSecretEnv(name, value)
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
