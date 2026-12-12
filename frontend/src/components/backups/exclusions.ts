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

/** One character of a class, unescaped. */
function getEsc(chunk: string): { char: string; rest: string } | null {
  if (chunk.length === 0 || chunk[0] === "-" || chunk[0] === "]") return null
  if (chunk[0] === "\\") {
    chunk = chunk.slice(1)
    if (chunk.length === 0) return null
  }
  const char = String.fromCodePoint(chunk.codePointAt(0)!)
  const rest = chunk.slice(char.length)
  if (rest.length === 0) return null
  return { char, rest }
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
        let char = ""
        if (!failed) {
          char = String.fromCodePoint(s.codePointAt(0)!)
          s = s.slice(char.length)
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
          let hi = lo.char
          if (chunk[0] === "-") {
            const high = getEsc(chunk.slice(1))
            if (!high) return null
            hi = high.char
            chunk = high.rest
          }
          // By code point, as Go compares runes: a string comparison orders
          // UTF-16 units, which puts a character past U+FFFF below U+E000.
          const at = char === "" ? -1 : char.codePointAt(0)!
          if (lo.char.codePointAt(0)! <= at && at <= hi.codePointAt(0)!) match = true
          ranges++
        }
        if (match === negated) failed = true
        break
      }
      case "?":
        if (!failed) {
          if (s[0] === "/") failed = true
          s = s.slice(String.fromCodePoint(s.codePointAt(0)!).length)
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
  const pattern = line.trim()
  return pattern === "/" ? pattern : pattern.replace(/\/+$/, "")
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
