/**
 * The Branches tab's search box, as a test of a branch or tag name.
 *
 * Case does not matter, and every word typed has to appear somewhere in the
 * name, in any order: a repository with hundreds of `feat/0.9.x-*` branches
 * is searched as "0.9.22 stack" as often as by a name's start, and a remote
 * branch is found by "origin release" as well as by `origin/release`. An
 * empty box matches everything. The words are read once per search, not
 * once per name, so a long paste over thousands of branches costs one pass.
 */
export function refNameMatcher(query: string): (name: string) => boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return () => true
  return (name) => {
    const haystack = name.toLowerCase()
    return words.every((word) => haystack.includes(word))
  }
}

/** Whether one name answers the search: `refNameMatcher` for a single name. */
export function matchesRefName(name: string, query: string): boolean {
  return refNameMatcher(query)(name)
}

/** Match githubrepos.ValidBranchName exactly. A reviewed base comes from
 * GitHub and must never be trimmed into a different branch. */
export function branchNameProblem(value: string): string | undefined {
  if (!value) return "A branch needs a name."
  if (new TextEncoder().encode(value).length > 255) return "At most 255 characters."
  if (value.startsWith("refs/")) return "Leave out refs/."
  if (value.startsWith("-")) return "It cannot start with '-'."
  if (value.startsWith("/") || value.endsWith("/") || value.includes("//")) {
    return "No empty part between slashes."
  }
  if (value.endsWith(".")) return "It cannot end with '.'."
  if (value.includes("..")) return "No '..'."
  if (value.includes("@{") || value === "@" || value === "HEAD") {
    return "Git reads that as a revision."
  }
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    // A surrogate left alone (a half-pasted emoji) reaches the backend as
    // U+FFFD, which it refuses as it refuses invalid UTF-8.
    const lone = code >= 0xd800 && code <= 0xdfff
    if (code < 0x20 || code === 0x7f || ch === "\uFFFD" || lone) return "No control characters."
    if (ch === " ") return "No spaces."
    if ("~^:?*[\\".includes(ch)) return `No '${ch}'.`
  }
  if (value.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) {
    return "No part may start with '.' or end with '.lock'."
  }
  return undefined
}
