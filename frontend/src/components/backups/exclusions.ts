/**
 * What a backup's run leaves out, read here the way the server reads it, so
 * the form says what a save would refuse on the step it is typed on, and the
 * two never disagree about a destination inside what is backed up.
 *
 * `match` is Go's `filepath.Match` (the runner's `backups.Excluded` and the
 * save's `excludedUnder` call it), carried over branch for branch: a `*`
 * takes the first place its chunk matches and never backtracks further,
 * which keeps it linear in practice and is also what decides the answer for
 * a pattern such as `a*b*c`. A regular expression would answer some of
 * those differently, and backtrack without bound on others.
 */

/** Go's `filepath.ErrBadPattern`, as `null` rather than a throw. */
type Matched = boolean | null

/**
 * A string as Go holds it: its UTF-8 bytes, one per character. Go's star
 * skips a byte at a time, so it can land inside a character, and what it then
 * reads there (`?` takes one byte of a broken character, a class sees
 * U+FFFD) decides answers a UTF-16 string cannot give: `*???` matches 😀.
 */
const encoder = new TextEncoder()
function goBytes(text: string): string {
  let out = ""
  for (const byte of encoder.encode(text)) out += String.fromCharCode(byte)
  return out
}

const RUNE_ERROR = 0xfffd
const continues = (s: string, i: number, lo = 0x80, hi = 0xbf) =>
  i < s.length && s.charCodeAt(i) >= lo && s.charCodeAt(i) <= hi

/**
 * Go's `utf8.DecodeRuneInString` on a byte string: the character at its
 * start and how many bytes it takes, U+FFFD and one for a broken one.
 */
function decodeRune(s: string): { rune: number; size: number } {
  const b0 = s.charCodeAt(0)
  if (b0 < 0x80) return { rune: b0, size: 1 }
  const b = (i: number) => s.charCodeAt(i) & 0x3f
  if (b0 >= 0xc2 && b0 <= 0xdf && continues(s, 1))
    return { rune: ((b0 & 0x1f) << 6) | b(1), size: 2 }
  if (b0 >= 0xe0 && b0 <= 0xef) {
    const lo = b0 === 0xe0 ? 0xa0 : 0x80
    const hi = b0 === 0xed ? 0x9f : 0xbf
    if (continues(s, 1, lo, hi) && continues(s, 2))
      return { rune: ((b0 & 0x0f) << 12) | (b(1) << 6) | b(2), size: 3 }
  }
  if (b0 >= 0xf0 && b0 <= 0xf4) {
    const lo = b0 === 0xf0 ? 0x90 : 0x80
    const hi = b0 === 0xf4 ? 0x8f : 0xbf
    if (continues(s, 1, lo, hi) && continues(s, 2) && continues(s, 3))
      return { rune: ((b0 & 0x07) << 18) | (b(1) << 12) | (b(2) << 6) | b(3), size: 4 }
  }
  return { rune: RUNE_ERROR, size: 1 }
}

/** Splits off the leading `*`s and the run up to the next unescaped one. */
function scanChunk(pattern: string): { star: boolean; chunk: string; rest: string } {
  let star = false
  while (pattern.length > 0 && pattern[0] === "*") {
    pattern = pattern.slice(1)
    star = true
  }
  let inRange = false
  let i = 0
  scan: for (; i < pattern.length; i++) {
    switch (pattern[i]) {
      case "\\":
        // An escape at the very end is left for matchChunk to refuse.
        if (i + 1 < pattern.length) i++
        break
      case "[":
        inRange = true
        break
      case "]":
        inRange = false
        break
      case "*":
        if (!inRange) break scan
        break
    }
  }
  return { star, chunk: pattern.slice(0, i), rest: pattern.slice(i) }
}

/** One character of a class, unescaped, as a code point. */
function getEsc(chunk: string): { rune: number; rest: string } | null {
  if (chunk.length === 0 || chunk[0] === "-" || chunk[0] === "]") return null
  if (chunk[0] === "\\") {
    chunk = chunk.slice(1)
    if (chunk.length === 0) return null
  }
  const { rune, size } = decodeRune(chunk)
  if (rune === RUNE_ERROR && size === 1) return null
  const rest = chunk.slice(size)
  if (rest.length === 0) return null
  return { rune, rest }
}

/** Matches one chunk at the start of `s`: what is left of `s`, or why not. */
function matchChunk(chunk: string, s: string): { rest: string; ok: boolean } | null {
  // Like Go, the whole chunk is read even once `s` has failed, so a bad
  // chunk is refused whatever it is matched against.
  let failed = false
  while (chunk.length > 0) {
    if (!failed && s.length === 0) failed = true
    switch (chunk[0]) {
      case "[": {
        let at = -1
        if (!failed) {
          const { rune, size } = decodeRune(s)
          at = rune
          s = s.slice(size)
        }
        chunk = chunk.slice(1)
        let negated = false
        if (chunk.length > 0 && chunk[0] === "^") {
          negated = true
          chunk = chunk.slice(1)
        }
        let match = false
        let ranges = 0
        for (;;) {
          if (chunk.length > 0 && chunk[0] === "]" && ranges > 0) {
            chunk = chunk.slice(1)
            break
          }
          const lo = getEsc(chunk)
          if (!lo) return null
          chunk = lo.rest
          let hi = lo.rune
          if (chunk[0] === "-") {
            const high = getEsc(chunk.slice(1))
            if (!high) return null
            hi = high.rune
            chunk = high.rest
          }
          if (lo.rune <= at && at <= hi) match = true
          ranges++
        }
        if (match === negated) failed = true
        break
      }
      case "?":
        if (!failed) {
          if (s[0] === "/") failed = true
          s = s.slice(decodeRune(s).size)
        }
        chunk = chunk.slice(1)
        break
      case "\\":
        chunk = chunk.slice(1)
        if (chunk.length === 0) return null
      // falls through to the literal it escapes
      default:
        if (!failed) {
          if (chunk[0] !== s[0]) failed = true
          s = s.slice(1)
        }
        chunk = chunk.slice(1)
    }
  }
  return failed ? { rest: "", ok: false } : { rest: s, ok: true }
}

/** Whether `pattern` matches all of `name`, or null for a malformed pattern. */
export function match(pattern: string, name: string): Matched {
  return matchBytes(goBytes(pattern), goBytes(name))
}

function matchBytes(pattern: string, name: string): Matched {
  pattern: while (pattern.length > 0) {
    const { star, chunk, rest } = scanChunk(pattern)
    pattern = rest
    if (star && chunk === "") return !name.includes("/")
    const here = matchChunk(chunk, name)
    if (here === null) return null
    if (here.ok && (here.rest.length === 0 || pattern.length > 0)) {
      name = here.rest
      continue
    }
    if (star) {
      // A byte at a time, as Go skips: see goBytes.
      for (let i = 0; i < name.length && name[i] !== "/"; i++) {
        const skipped = matchChunk(chunk, name.slice(i + 1))
        if (skipped === null) return null
        if (skipped.ok) {
          if (pattern.length === 0 && skipped.rest.length > 0) continue
          name = skipped.rest
          continue pattern
        }
      }
    }
    // Go stops here without reading the rest of the pattern: a malformed
    // chunk after one that failed is not refused.
    return false
  }
  return name.length === 0
}

/** Go's `filepath.Clean` for an absolute path: no `.`, `..`, `//` or trailing `/`. */
export function cleanPath(path: string): string {
  const parts: string[] = []
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `/${parts.join("/")}`
}

function base(path: string): string {
  const clean = cleanPath(path)
  return clean === "/" ? "/" : clean.slice(clean.lastIndexOf("/") + 1)
}

function parent(path: string): string {
  const clean = cleanPath(path)
  const at = clean.lastIndexOf("/")
  return at <= 0 ? "/" : clean.slice(0, at)
}

/**
 * A line as a save keeps it: trimmed, and a folder's trailing `/` taken off
 * (`normaliseExcludes`). Empty lines are dropped.
 */
export function normalisePattern(line: string): string {
  const pattern = goTrimSpace(line)
  if (pattern === "/") return pattern
  let end = pattern.length
  while (end > 0 && pattern[end - 1] === "/") end--
  return pattern.slice(0, end)
}

/**
 * Go's `strings.TrimSpace`, which takes off either end what `unicode.IsSpace`
 * calls space. It is not JavaScript's `trim()`: Go takes U+0085 and keeps
 * U+FEFF. Walked by index rather than by an anchored regex, whose `[…]+$`
 * goes back over a long run of spaces inside the line at every start in it.
 */
function goTrimSpace(line: string): string {
  let start = 0
  let end = line.length
  while (start < end && isGoSpace(line.charCodeAt(start))) start++
  while (end > start && isGoSpace(line.charCodeAt(end - 1))) end--
  return line.slice(start, end)
}

function isGoSpace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0x85 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  )
}

/**
 * `backups.Excluded`: the base name, then the whole path, then a folder an
 * absolute pattern names and everything under it.
 */
export function excluded(path: string, patterns: string[]): boolean {
  const name = base(path)
  for (const line of patterns) {
    const pattern = normalisePattern(line)
    if (pattern === "") continue
    if (match(pattern, name) === true) return true
    if (match(pattern, path) === true) return true
    if (path.startsWith(`${pattern.replace(/\/$/, "")}/`)) return true
  }
  return false
}

/** Whether `path` is `folder` or under it. */
export function within(folder: string, path: string): boolean {
  const root = cleanPath(folder)
  const at = cleanPath(path)
  return at === root || at.startsWith(root === "/" ? "/" : `${root}/`)
}

/**
 * `excludedUnder`: whether a run walking `source` passes over `path`, because
 * it or a folder between it and the source is left out.
 */
export function excludedUnder(source: string, path: string, patterns: string[]): boolean {
  const root = cleanPath(source)
  let at = cleanPath(path)
  for (;;) {
    if (excluded(at, patterns)) return true
    if (at === root) return false
    const up = parent(at)
    if (up === at) return false
    at = up
  }
}

/**
 * Why a list of exclusions cannot be saved, in the server's words, or null:
 * a malformed pattern, a relative path the run never matches, or a pattern
 * that leaves out a whole source.
 */
export function exclusionProblem(patterns: string[], sources: string[]): string | null {
  for (const line of patterns) {
    const pattern = normalisePattern(line)
    if (!pattern) continue
    if (match(pattern, "") === null) return `${pattern} is not a pattern that can be matched.`
    if (pattern.includes("/") && !pattern.startsWith("/"))
      return `Leave out a full path such as /srv/app/cache, or a bare name such as node_modules: ${pattern} is neither.`
    const whole = sources.find((source) => excluded(cleanPath(source), [pattern]))
    if (whole)
      return `${pattern} leaves out the whole of ${cleanPath(whole)}, so the backup would take nothing from it.`
  }
  return null
}
