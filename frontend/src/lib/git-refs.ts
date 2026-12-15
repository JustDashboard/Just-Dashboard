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
