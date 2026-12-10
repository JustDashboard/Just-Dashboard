import { describe, expect, test } from "bun:test"
import {
  composeFileLabel,
  composeOutline,
  diffCounts,
  diffHunks,
  doneWord,
  errorLine,
  lineDiff,
  outlineAt,
  sameFile,
  shortDigest,
  splitImage,
} from "./stack-views"

const COMPOSE = `name: shop

services:
  web:
    image: nginx:1.27-alpine
    volumes:
      - ./nginx:/etc/nginx/conf.d:ro
      - static:/srv/static
  api:
    build: ./app
    env_file: .env
    healthcheck:
      test: ["CMD", "true"]
  worker:
    build:
      context: ./worker
      dockerfile: Dockerfile.prod
    env_file:
      - .env
      - path: ./worker.env
    volumes:
    - type: bind
      source: ./data/queue
      target: /queue
    - type: volume
      source: cache
      target: /cache

networks:
  frontend:

volumes:
  static:
  cache:
`

describe("composeOutline", () => {
  test("a line of a million blanks is read in linear time", () => {
    const started = performance.now()
    composeOutline(`services:\n  web:${" ".repeat(1_000_000)}x\n${" ".repeat(1_000_000)}\n`)
    sameFile(" ".repeat(1_000_000) + "x", " ".repeat(1_000_000) + "y")
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test("lists the top-level keys and the names directly under each, with their lines", () => {
    const outline = composeOutline(COMPOSE)
    expect(outline.map((s) => [s.key, s.line])).toEqual([
      ["name", 1],
      ["services", 3],
      ["networks", 29],
      ["volumes", 32],
    ])
    expect(outline[1].children).toEqual([
      { key: "web", line: 4 },
      { key: "api", line: 9 },
      { key: "worker", line: 14 },
    ])
    expect(outline[3].children.map((c) => c.key)).toEqual(["static", "cache"])
  })

  test("a service's own keys are never read as services, at any indentation", () => {
    const four = "services:\n    db:\n        image: postgres\n    cache:\n        image: redis\n"
    expect(composeOutline(four)[0].children.map((c) => c.key)).toEqual(["db", "cache"])
  })

  test("skips comments, blank lines and the document marker", () => {
    const text = "---\n# the stack\nservices:\n  # a comment\n  web:\n    image: x\n"
    expect(composeOutline(text)).toEqual([
      { key: "services", line: 3, children: [{ key: "web", line: 5 }] },
    ])
  })

  test("outlineAt names the section and service a line is in", () => {
    const outline = composeOutline(COMPOSE)
    expect(outlineAt(outline, 11)).toEqual({ section: "services", child: "api" })
    expect(outlineAt(outline, 3)).toEqual({ section: "services", child: undefined })
    expect(outlineAt(outline, 30)).toEqual({ section: "networks", child: "frontend" })
  })
})

test("errorLine reads the line compose stopped on", () => {
  expect(errorLine("yaml: line 12: did not find expected key")).toBe(12)
  // Compose 5.6, as `config --quiet` answers a draft on stdin.
  expect(
    errorLine(
      "failed to parse -: go-yaml load error in scanner (while scanning a simple key) at L4.C3-L5.C1: could not find expected ':'",
    ),
  ).toBe(4)
  expect(errorLine("the pipeline 3 is not a line number")).toBeUndefined()
  // Checked among the stack's other files, Compose 5.6 names the one it could
  // not read: a line of another file is no line of the draft.
  expect(
    errorLine(
      "failed to parse /srv/shop/compose.prod.yaml: go-yaml load error in scanner at L5.C5: mapping values are not allowed in this context",
    ),
  ).toBeUndefined()
  expect(
    errorLine("failed to parse /srv/my shop/compose.yaml: yaml: line 3: did not find expected key"),
  ).toBeUndefined()
  expect(errorLine("/srv/shop/compose.prod.yaml: services.web.foo false schema")).toBeUndefined()
  expect(
    errorLine(
      "failed to parse -: go-yaml load error in parser at L5.C1: did not find expected node content",
    ),
  ).toBe(5)
  // Linear on a long line that only looks like a path.
  expect(errorLine(`/${"a".repeat(200_000)} line 9`)).toBe(9)
  expect(errorLine("services.web Additional property foo is not allowed")).toBeUndefined()
  expect(errorLine(undefined)).toBeUndefined()
})

describe("lineDiff", () => {
  test("marks what was removed and added, grouped by the service each line is under", () => {
    const before = "services:\n  api:\n    image: node:20\n  db:\n    image: postgres\n"
    const after = "services:\n  api:\n    image: node:22\n  db:\n    image: postgres\n"
    const diff = lineDiff(before, after)
    expect(diff.filter((l) => l.kind !== "same")).toEqual([
      { kind: "removed", text: "    image: node:20", section: "api" },
      { kind: "added", text: "    image: node:22", section: "api" },
    ])
    expect(diffCounts(diff)).toEqual({ added: 1, removed: 1 })
  })

  test("keeps three lines around a change and leaves a gap for the rest", () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`)
    const after = [...lines]
    after[2] = "changed early"
    after[17] = "changed late"
    const diff = lineDiff(lines.join("\n"), after.join("\n"))
    expect(diff.filter((l) => l.kind === "gap")).toHaveLength(1)
    expect(diff[0]).toEqual({ kind: "same", text: "line 0", section: "" })
    expect(diff.at(-1)).toEqual({ kind: "same", text: "line 19", section: "" })
  })

  test("a change to a service's own key line is that service's, comment or not", () => {
    const before = "services:\n  web:\n    image: nginx\n  db:\n    image: postgres\n"
    const after = "services:\n  web:\n    image: nginx\n  db:  # pinned\n    image: postgres\n"
    const hunks = diffHunks(lineDiff(before, after))
    expect(hunks.map((h) => h.section)).toEqual(["db"])
    expect(lineDiff(before, after).at(-1)).toEqual({
      kind: "same",
      text: "    image: postgres",
      section: "db",
    })
  })

  test("two identical files have no diff, whatever whitespace trails them", () => {
    expect(lineDiff("a: 1\nb: 2\n", "a: 1\nb: 2\n\n\n")).toEqual([])
  })

  test("diffHunks heads each run between gaps with the service its first change is under", () => {
    const before = COMPOSE
    const after = COMPOSE.replace("nginx:1.27-alpine", "nginx:1.28-alpine").replace(
      "path: ./worker.env",
      "path: ./worker.prod.env",
    )
    const hunks = diffHunks(lineDiff(before, after))
    expect(hunks.map((h) => [h.section, h.added, h.removed])).toEqual([
      ["web", 1, 1],
      ["worker", 1, 1],
    ])
  })
})

test("splitImage finds the tag past a registry's port", () => {
  expect(splitImage("python:3.12-slim")).toEqual({ repo: "python", tag: "3.12-slim" })
  expect(splitImage("registry:5000/team/app")).toEqual({
    repo: "registry:5000/team/app",
    tag: "latest",
  })
  expect(splitImage("registry:5000/team/app:v2")).toEqual({
    repo: "registry:5000/team/app",
    tag: "v2",
  })
})

describe("history", () => {
  test("doneWord says what each action did", () => {
    expect(doneWord("up")).toBe("Deployed")
    expect(doneWord("update")).toBe("Pulled and redeployed")
    expect(doneWord(undefined)).toBe("Deployed")
    expect(doneWord("build")).toBe("Build")
  })

  test("sameFile ignores trailing whitespace, as the server's hash does", () => {
    expect(sameFile("a: 1\n", "a: 1")).toBe(true)
    expect(sameFile("a: 1", "a: 2")).toBe(false)
    expect(sameFile(undefined, "a: 1")).toBe(false)
  })

  test("shortDigest keeps the repository and the hash's head and tail", () => {
    expect(
      shortDigest("nginx@sha256:5f0574409b3add89581b96c68afe9e9c7b284651c3a974b6e8bac46bf95e6b7f"),
    ).toEqual({ repo: "nginx", hash: "5f0574409b3a…6b7f" })
    expect(shortDigest("sha256:abc")).toEqual({ repo: "", hash: "abc" })
  })
})

test("a compose file is named by its path in the stack's folder", () => {
  expect(composeFileLabel("/srv/shop/compose.prod.yaml", "/srv/shop")).toBe("compose.prod.yaml")
  expect(composeFileLabel("/srv/shop/deploy/prod.yaml", "/srv/shop/")).toBe("deploy/prod.yaml")
  // A folder that only starts the same is another folder.
  expect(composeFileLabel("/srv/shop-old/compose.yaml", "/srv/shop")).toBe(
    "/srv/shop-old/compose.yaml",
  )
  expect(composeFileLabel("/etc/compose.yaml")).toBe("/etc/compose.yaml")
})
