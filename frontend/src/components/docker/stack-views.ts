import type { DiffLine, StackDeployment } from "@/lib/types"
import { LANES } from "@/lib/hue"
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
    const line = raw.replace(/\s+$/, "")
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

/** Compose's complaint names the line it stopped on, when it names one. */
export function errorLine(message: string | undefined): number | undefined {
  const match = message && /line (\d+)/i.exec(message)
  return match ? Number(match[1]) : undefined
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

/**
 * Each configuration's colour, so two deployments of the same file are seen
 * to be the same before their hashes are read: the lanes in the order the
 * files first appear, oldest first, so the versions a history holds never
 * share one — a hash's own hue would put two of three on the same colour.
 * The lanes, not every hue: a red file would read as a failed one.
 */
export function configHues(records: Pick<StackDeployment, "configHash" | "createdAt">[]) {
  const out = new Map<string, string>()
  const ordered = [...records].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  for (const record of ordered) {
    if (!out.has(record.configHash)) out.set(record.configHash, LANES[out.size % LANES.length])
  }
  return out
}

export type HistorySpan = {
  id: number
  hash: string
  /** Where the span starts and how far it runs, as fractions of the strip. */
  start: number
  width: number
  /** The file was not the one the record before this used. */
  changed: boolean
}

/**
 * The records as spans of time, oldest on the left: each runs from its
 * moment to the next one's, and the newest runs to now. A span is the file
 * that action used, so the strip reads as which configuration was live when.
 */
export function historySpans(records: StackDeployment[], now: number): HistorySpan[] {
  const ordered = [...records].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  if (ordered.length === 0) return []
  const first = Date.parse(ordered[0].createdAt)
  const total = Math.max(now - first, 1)
  return ordered.map((record, i) => {
    const from = Date.parse(record.createdAt)
    const to = i + 1 < ordered.length ? Date.parse(ordered[i + 1].createdAt) : now
    return {
      id: record.id,
      hash: record.configHash,
      start: (from - first) / total,
      width: Math.max(to - from, 0) / total,
      changed: i > 0 && ordered[i - 1].configHash !== record.configHash,
    }
  })
}

/** Whether a record's file is the one on disk now, ignoring trailing whitespace as the hash does. */
export function sameFile(a: string | undefined, b: string | undefined) {
  return a !== undefined && b !== undefined && a.replace(/\s+$/, "") === b.replace(/\s+$/, "")
}

/** A digest as a reader can tell two apart: the repository, then the hash's head and tail. */
export function shortDigest(digest: string) {
  const at = digest.indexOf("@")
  const repo = at > 0 ? digest.slice(0, at) : ""
  const hash = (at > 0 ? digest.slice(at + 1) : digest).replace(/^sha256:/, "")
  return { repo, hash: hash.length > 16 ? `${hash.slice(0, 12)}…${hash.slice(-4)}` : hash }
}
