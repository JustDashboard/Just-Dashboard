import { describe, expect, test } from "bun:test"
import { fileRoles } from "./stack-file-roles"
import {
  closedRead,
  gitMarks,
  listedWhenThere,
  missingWords,
  readRows,
  readsLine,
  targetsOf,
} from "./stack-file-reads"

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
      ["override", "compose.override.yml"],
      ["override", "compose.override.yaml"],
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

  test("lists the override compose merges only beside a file found by its own name", () => {
    const named = (compose) => readRows([], DIR, compose).filter((r) => r.place === "override")
    expect(named("/srv/shop/docker-compose.yml").map((r) => r.name)).toEqual([
      "docker-compose.override.yml",
      "docker-compose.override.yaml",
    ])
    expect(named("/srv/shop/prod.yaml")).toEqual([])
    expect(named("/srv/shop/deploy/compose.yaml")).toEqual([])
    const [override] = named("/srv/shop/compose.yaml")
    expect(listedWhenThere(override)).toBe(true)
    expect(readsLine(override)).toEqual({ verb: "merged over it", services: [] })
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

  test("a stack rooted at / keeps its files in the directory group", () => {
    const list = readRows(
      fileRoles("services:\n  api:\n    build: /srv/app", "/"),
      "/",
      "/compose.yaml",
    )
    expect(list.find((row) => row.place === "compose").name).toBe("compose.yaml")
    expect(list.find((row) => row.place === "inside").name).toBe("srv/app")
  })
})

test("closed paths distinguish optional files, missing requirements and unanswered checks", () => {
  const list = rows()
  const env = list.find((row) => row.name === ".env")
  expect(closedRead(env, "missing")).toMatchObject({ label: "Missing", tone: "danger" })
  expect(closedRead(env, "unknown")?.label).toBe("Unknown")
  expect(closedRead(env, "outside")?.label).toBe("Restricted")
  expect(closedRead(env, undefined)).toBeUndefined()
  expect(
    closedRead(
      list.find((row) => row.name === "extra.env"),
      "missing",
    )?.label,
  ).toBe("Optional")
  expect(
    closedRead(
      list.find((row) => row.place === "compose"),
      "outside",
    ),
  ).toBeUndefined()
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
