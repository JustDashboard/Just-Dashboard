import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/*
  A question names the reads it is decided on (`useConfirm(restsOn)`), and its button waits for
  them. A read that turns its failure into a value has always answered, so a question that names
  one opens on what the page remembered although the server said nothing. And a `refresh` that is
  written on the spot is no poll's own.
*/

const root = fileURLToPath(new URL("..", import.meta.url))
const sources = readdirSync(root, { recursive: true })
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => [file, readFileSync(join(root, file), "utf8")])

/** What stands in the brackets that open at `from`. */
function within(text, from) {
  let depth = 0
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "(") depth += 1
    if (text[at] === ")" && --depth === 0) return text.slice(from + 1, at)
  }
  return text.slice(from + 1)
}

/** The first of some arguments: what is named, whether one read, a list, or `{ refresh }`. */
const named = (args) => /^\s*(\[[^\]]*\]|\{[^}]*\}|[\w.]+)/.exec(args)?.[1] ?? ""

function faults(text) {
  const found = []
  for (const use of text.matchAll(/\buseConfirm(?:<[^(]*>)?\(/g)) {
    const reads = named(within(text, use.index + use[0].length - 1))
    if (reads.includes("=>")) found.push(reads)
    for (const [read] of reads.matchAll(/\w+/g)) {
      const poll = new RegExp(`\\bconst ${read}\\b[^=\\n]*= usePoll(?:<[^(]*>)?\\(`).exec(text)
      if (poll && /\.catch\(|\bcatch\b/.test(within(text, poll.index + poll[0].length - 1)))
        found.push(read)
    }
  }
  return found
}

test("no question rests on a read that swallows its failure", () => {
  expect(sources.length).toBeGreaterThan(500)
  expect(sources.flatMap(([file, text]) => faults(text).map((read) => [file, read]))).toEqual([])
})

test("such a read is found", () => {
  const swallowing = `
    const table = usePoll((signal) => get("/processes", signal).catch(() => null), 2000)
    const { confirm, dialog } = useConfirm(`
  expect(faults(`${swallowing}table)`)).toEqual(["table"])
  expect(faults(`${swallowing}[list, table], rows)`)).toEqual(["table"])
  expect(faults(`${swallowing}list)`)).toEqual([])
  expect(faults("useConfirm({ refresh: () => list.refresh() })")).toHaveLength(1)
})
