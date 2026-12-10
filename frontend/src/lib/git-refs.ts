/**
 * Whether a branch or tag name answers the Branches tab's search box.
 *
 * Case does not matter, and every word typed has to appear somewhere in the
 * name, in any order: a repository with hundreds of `feat/0.9.x-*` branches
 * is searched as "0.9.3 stack" as often as by a name's start, and a remote
 * branch is found by "origin release" as well as by `origin/release`. An
 * empty box matches everything.
 */
export function matchesRefName(name: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = name.toLowerCase()
  return words.every((word) => haystack.includes(word))
}
