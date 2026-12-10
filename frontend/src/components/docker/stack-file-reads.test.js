import { describe, expect, test } from "bun:test"
import { fileRoles } from "./stack-file-roles"
import { gitMarks, missingWords, readRows, readsLine, targetsOf } from "./stack-file-reads"

const DIR = "/srv/shop"
const COMPOSE = `services:
  web:
    volumes:
      - ./nginx:/etc/nginx/conf.d:ro
      - /srv/shop-media:/media
      - \${DATA}/x:/x
  api:
    build: ./app
    env_file: [.env, { path: extra.env, required: false }]
    volumes:
      - ./nginx:/etc/api/nginx
`
const rows = () => readRows(fileRoles(COMPOSE, DIR), DIR, "/srv/shop/compose.yaml")

describe("readRows", () => {
  test("lists the directory, the compose file and .env first, then inside, out, and filled in", () => {
    expect(rows().map((r) => [r.place, r.name])).toEqual([
      ["directory", "shop"],
      ["compose", "compose.yaml"],
      ["variables", ".env"],
      ["inside", "nginx"],
      ["inside", "app"],
      ["inside", "extra.env"],
      ["outside", "/srv/shop-media"],
      ["unresolved", "${DATA}/x"],
    ])
  })

  test("gathers every use of one path into its row, and knows a build context is a folder", () => {
    const nginx = rows().find((r) => r.name === "nginx")
    expect(nginx.uses.map((u) => u.service)).toEqual(["web", "api"])
    expect(readsLine(nginx)).toEqual({ verb: "mounted into", services: ["web", "api"] })
    expect(targetsOf(nginx)).toEqual(["web: /etc/nginx/conf.d", "api: /etc/api/nginx"])
    expect(rows().find((r) => r.name === "app").folder).toBe(true)
    expect(readsLine(rows().find((r) => r.name === ".env"))).toEqual({
      verb: "read by",
      services: ["api"],
    })
  })

  test("names a compose file out of the directory by its whole path", () => {
    const out = readRows([], DIR, "/srv/other/compose.yaml")
    expect(out.map((r) => [r.place, r.name])).toEqual([
      ["directory", "shop"],
      ["compose", "/srv/other/compose.yaml"],
      ["variables", ".env"],
    ])
    expect(readsLine(out[1])).toEqual({ verb: "the stack", services: [] })
    expect(readsLine(out[2])).toEqual({ verb: "variables", services: [] })
  })
})

describe("missingWords", () => {
  const row = (uses) => ({ key: "k", name: "k", place: "inside", folder: false, uses })
  test("says what a missing path costs by the worst thing that reads it", () => {
    expect(missingWords(row([{ role: "mount", written: "x" }]))).toEqual({
      words: "Docker creates it empty, owned by root",
      tone: "warning",
    })
    expect(missingWords(row([{ role: "mount" }, { role: "build" }])).words).toBe(
      "Compose cannot build from it",
    )
    expect(missingWords(row([{ role: "secret" }])).tone).toBe("danger")
    expect(missingWords(row([{ role: "include" }])).words).toBe(
      "Compose cannot read the stack without it",
    )
  })

  test("says nothing of an env file compose may go on without", () => {
    expect(missingWords(row([{ role: "env", optional: true }]))).toBeNull()
    expect(missingWords(row([]))).toBeNull()
  })
})

test("gitMarks marks each changed path and the folders above it inside the stack", () => {
  const marks = gitMarks(
    {
      repo: { path: "/srv" },
      files: [
        { path: "shop/nginx/site.conf", label: "modified" },
        { path: "shop/backups/", label: "untracked" },
        { path: "other/x", label: "modified" },
      ],
    },
    DIR,
  )
  expect([...marks]).toEqual([
    ["/srv/shop/nginx/site.conf", "modified"],
    ["/srv/shop/nginx", "changes inside"],
    ["/srv/shop/backups", "untracked"],
  ])
})
