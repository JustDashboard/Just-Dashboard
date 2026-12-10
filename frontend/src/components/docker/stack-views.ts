import type { DiffLine } from "@/lib/types"
import { lineDiff as sharedLineDiff } from "@/lib/line-diff"

/**
 * What a stack's other views read out of its compose file, its deployment
 * records and a diff between two files — pure, so each reading is tested
 * apart from the page that draws it.
 */

/* ------------------------------------------------------------- outline -- */

export type OutlineEntry = { key: string; line: number }
export type OutlineSection = OutlineEntry & { children: OutlineEntry[] }

const KEY = /^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+'):(\s|$)/

/**
 * The file's top-level keys and the names under each — the services, the
 * networks, the volumes — with the line each starts on, read from
 * indentation the way compose's own files are written. A child is a key at
 * the first indentation its section uses, so a service's `image:` four
 * spaces in is never mistaken for a service.
 */
export function composeOutline(text: string): OutlineSection[] {
  const out: OutlineSection[] = []
  let section: OutlineSection | undefined
  let childIndent = -1
  text.split("\n").forEach((raw, i) => {
    // trimEnd, not /\s+$/: the regex retries from every blank of a long run of them.
    const line = raw.trimEnd()
    const body = line.trimStart()
    if (!body || body.startsWith("#") || body === "---") return
    const indent = line.length - body.length
    const key = KEY.exec(body)?.[1]?.replace(/^["']|["']$/g, "")
    if (indent === 0) {
      section = key ? { key, line: i + 1, children: [] } : undefined
      childIndent = -1
      if (section) out.push(section)
      return
    }
    if (!section || !key) return
    if (childIndent < 0) childIndent = indent
    if (indent === childIndent) section.children.push({ key, line: i + 1 })
  })
  return out
}

/** The section and child a line sits in: where the cursor is, said as the outline says it. */
export function outlineAt(outline: OutlineSection[], line: number) {
  const section = [...outline].reverse().find((s) => s.line <= line)
  const child = section && [...section.children].reverse().find((c) => c.line <= line)
  return { section: section?.key, child: child?.key }
}

/**
 * The draft's line compose stopped on, when it names one. A draft is checked
 * among the stack's other files, and compose names the file it could not
 * read: the draft, on stdin, as "-", any other by its path, and a line of
 * that file is no line of the draft.
 */
export function errorLine(message: string | undefined): number | undefined {
  if (!message) return undefined
  const file = /^(?:failed to parse |parsing |validating )?(\/[^:\n]*|-):\s/.exec(message)
  if (file && file[1] !== "-") return undefined
  // Compose 2 said "yaml: line 12"; Compose 5's go-yaml says "at L4.C3-L5.C1".
  const match = /\bline (\d+)|\bL(\d+)\.C\d+/.exec(message)
  return match ? Number(match[1] ?? match[2]) : undefined
}

/* ---------------------------------------------------------------- diff -- */

/**
 * Which service a line belongs to, from indentation: the server's
 * `trackSection`, so a diff made here groups as the preview's does — and a
 * key with a comment after it is still the key.
 */
function trackSection(current: string, line: string) {
  const trimmed = line.replace(/[ \t]+$/, "")
  const body = trimmed.trim().replace(/\s+#.*$/, "")
  if (!body || body.startsWith("#")) return current
  const indent = trimmed.length - trimmed.trimStart().length
  if (indent === 0) {
    const cut = body.indexOf(":")
    return cut >= 0 ? body.slice(0, cut) : current
  }
  if (indent === 2 && body.endsWith(":")) return body.slice(0, -1)
  return current
}

/**
 * Two versions of a compose file as the lines that changed between them,
 * each under its service: the shared diff (`lib/line-diff.ts`) with the
 * server's section rule.
 */
export const lineDiff = (before: string, after: string): DiffLine[] =>
  sharedLineDiff(before, after, { sectionOf: trackSection })

export type DiffHunk = { section?: string; lines: DiffLine[]; added: number; removed: number }

/**
 * A diff as its hunks — the runs between two gaps — each named for the
 * service its first change is under, so a hunk is headed by what it changes.
 */
export function diffHunks(lines: DiffLine[]): DiffHunk[] {
  const hunks: DiffHunk[] = []
  let hunk: DiffHunk | undefined
  for (const line of lines) {
    if (line.kind === "gap") {
      hunk = undefined
      continue
    }
    if (!hunk) {
      hunk = { lines: [], added: 0, removed: 0 }
      hunks.push(hunk)
    }
    hunk.lines.push(line)
    if (line.kind === "added") hunk.added++
    if (line.kind === "removed") hunk.removed++
    if (!hunk.section && line.kind !== "same" && line.section) hunk.section = line.section
  }
  return hunks
}

/**
 * A compose file named for a heading over its changes: by its path in the
 * stack's folder when it is in it, else by its whole path.
 */
export function composeFileLabel(path: string, workingDir?: string) {
  const folder = workingDir?.replace(/\/+$/, "")
  return folder && path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path
}

/** @deprecated import `diffCounts` from `@/lib/line-diff`, where it moved in 0.9.0. */
export { diffCounts } from "@/lib/line-diff"

/** An image reference's repository and tag: the tag is after the last colon past the last slash. */
export function splitImage(image: string) {
  const slash = image.lastIndexOf("/")
  const colon = image.lastIndexOf(":")
  if (colon > slash) return { repo: image.slice(0, colon), tag: image.slice(colon + 1) }
  return { repo: image, tag: "latest" }
}

/* ------------------------------------------------------------- history -- */

/** What a recorded action did, as the past tense the list reads in. */
export const DONE: Record<string, string> = {
  up: "Deployed",
  update: "Pulled and redeployed",
  restart: "Restarted",
  recreate: "Recreated",
  stop: "Stopped",
  start: "Started",
  down: "Stopped and removed",
}

export function doneWord(action: string | undefined) {
  return DONE[action ?? "up"] ?? (action ? action[0].toUpperCase() + action.slice(1) : "Deployed")
}

/** Whether a record's file is the one on disk now, ignoring trailing whitespace as the hash does. */
export function sameFile(a: string | undefined, b: string | undefined) {
  return a !== undefined && b !== undefined && a.trimEnd() === b.trimEnd()
}

/** A digest as a reader can tell two apart: the repository, then the hash's head and tail. */
export function shortDigest(digest: string) {
  const at = digest.indexOf("@")
  const repo = at > 0 ? digest.slice(0, at) : ""
  const hash = (at > 0 ? digest.slice(at + 1) : digest).replace(/^sha256:/, "")
  return { repo, hash: hash.length > 16 ? `${hash.slice(0, 12)}…${hash.slice(-4)}` : hash }
}
