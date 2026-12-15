import { describe, expect, test } from "bun:test"
import { fileRoles, readTree, walkPath } from "./stack-file-roles"

const DIR = "/srv/shop"
const roles = (text, dir = DIR, fileDir) =>
  fileRoles(text, dir, fileDir).map((role) =>
    Object.fromEntries(Object.entries(role).filter(([, v]) => v !== undefined)),
  )

describe("fileRoles", () => {
  test("reads build contexts, bind mounts and env files in their short and long forms", () => {
    const text = `name: shop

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
        required: false
    volumes:
    - type: bind
      source: ./data/queue
      target: /queue
    - type: volume
      source: cache
      target: /cache
volumes:
  static:
  cache:
`
    expect(roles(text)).toEqual([
      {
        role: "mount",
        written: "./nginx",
        service: "web",
        target: "/etc/nginx/conf.d",
        path: "/srv/shop/nginx",
      },
      { role: "build", written: "./app", service: "api", path: "/srv/shop/app" },
      { role: "env", written: ".env", service: "api", path: "/srv/shop/.env" },
      { role: "build", written: "./worker", service: "worker", path: "/srv/shop/worker" },
      {
        role: "dockerfile",
        written: "Dockerfile.prod",
        service: "worker",
        path: "/srv/shop/worker/Dockerfile.prod",
      },
      { role: "env", written: ".env", service: "worker", path: "/srv/shop/.env" },
      {
        role: "env",
        written: "./worker.env",
        service: "worker",
        optional: true,
        path: "/srv/shop/worker.env",
      },
      {
        role: "mount",
        written: "./data/queue",
        service: "worker",
        target: "/queue",
        path: "/srv/shop/data/queue",
      },
    ])
  })

  test("keeps absolute paths and paths that climb out, walked to where they are", () => {
    const text = `services:
  db:
    build: .
    volumes:
      - pgdata:/var/lib/postgresql/data
      - /etc/ssl:/etc/ssl:ro
      - ../shared:/shared
      - ./a/../b/./c:/c
      - /anonymous
`
    expect(roles(text).map((r) => [r.role, r.path])).toEqual([
      ["build", "/srv/shop"],
      ["mount", "/etc/ssl"],
      ["mount", "/srv/shared"],
      ["mount", "/srv/shop/b/c"],
    ])
  })

  test("says what compose fills in as it runs rather than guessing it", () => {
    const text = `services:
  app:
    volumes:
      - \${DATA_DIR:-./data}:/data
      - \${HOME}/.ssh:/root/.ssh:ro
      - ~/backups:/backups
      - \${VOLUME_NAME}:/named
    env_file: \${ENV_FILE}
`
    expect(roles(text)).toEqual([
      { role: "env", written: "${ENV_FILE}", service: "app", unresolved: "variable" },
      {
        role: "mount",
        written: "${DATA_DIR:-./data}",
        service: "app",
        target: "/data",
        unresolved: "variable",
      },
      {
        role: "mount",
        written: "${HOME}/.ssh",
        service: "app",
        target: "/root/.ssh",
        unresolved: "variable",
      },
      {
        role: "mount",
        written: "~/backups",
        service: "app",
        target: "/backups",
        unresolved: "home",
      },
    ])
  })

  test("reads env_file as a string, a list, and a list of path and required", () => {
    const text = `services:
  a:
    env_file: a.env
  b:
    env_file: [b.env, "./b2.env"]
  c:
    env_file:
      - c.env
      - path: c2.env
        required: true
      - { path: ./c3.env, required: false }
`
    expect(roles(text).map((r) => [r.service, r.path, r.optional ?? false])).toEqual([
      ["a", "/srv/shop/a.env", false],
      ["b", "/srv/shop/b.env", false],
      ["b", "/srv/shop/b2.env", false],
      ["c", "/srv/shop/c.env", false],
      ["c", "/srv/shop/c2.env", false],
      ["c", "/srv/shop/c3.env", true],
    ])
  })

  test("reads a build as a string, an object with a Dockerfile, and leaves remote contexts", () => {
    const text = `services:
  a:
    build: ./a
  b:
    build:
      dockerfile: docker/b.Dockerfile
  c:
    build: { context: ../c, dockerfile: /opt/c/Dockerfile }
  d:
    build: https://github.com/example/app.git#main
  e:
    build:
      context: git@github.com:example/app.git
      dockerfile: Dockerfile
`
    expect(roles(text).map((r) => [r.service, r.role, r.path])).toEqual([
      ["a", "build", "/srv/shop/a"],
      ["b", "build", "/srv/shop"],
      ["b", "dockerfile", "/srv/shop/docker/b.Dockerfile"],
      ["c", "build", "/srv/c"],
      ["c", "dockerfile", "/opt/c/Dockerfile"],
    ])
  })

  test("reads configs and secrets with a file, by the services that take them", () => {
    const text = `services:
  web:
    configs:
      - site
      - source: tls
        target: /etc/tls.conf
    secrets: [db_password]
configs:
  site:
    file: ./site.conf
  tls:
    file: ./tls.conf
  inline:
    content: "x"
  spare:
    file: ./spare.conf
secrets:
  db_password:
    file: ./secrets/db.txt
  token:
    environment: TOKEN
`
    expect(roles(text).map((r) => [r.role, r.service, r.path, r.target])).toEqual([
      ["config", "web", "/srv/shop/site.conf", undefined],
      ["config", "web", "/srv/shop/tls.conf", "/etc/tls.conf"],
      ["secret", "web", "/srv/shop/secrets/db.txt", undefined],
      ["config", undefined, "/srv/shop/spare.conf", undefined],
    ])
  })

  test("reads include in every form, and extends with a file, against the file's own folder", () => {
    const text = `include:
  - base.yaml
  - path: ./monitoring/compose.yaml
  - path: [a.yaml, ./b.yaml]
    project_directory: ./sub
    env_file: sub.env
services:
  web:
    extends:
      file: common.yaml
      service: base
  api:
    extends: web
`
    expect(roles(text, DIR, "/srv/shop/deploy").map((r) => [r.role, r.service, r.path])).toEqual([
      ["extends", "web", "/srv/shop/deploy/common.yaml"],
      ["include", undefined, "/srv/shop/deploy/base.yaml"],
      ["include", undefined, "/srv/shop/deploy/monitoring/compose.yaml"],
      ["include", undefined, "/srv/shop/deploy/a.yaml"],
      ["include", undefined, "/srv/shop/deploy/b.yaml"],
      ["env", undefined, "/srv/shop/deploy/sub/sub.env"],
    ])
    expect(roles("include: other.yaml\n").map((r) => r.path)).toEqual(["/srv/shop/other.yaml"])
  })

  test("is not thrown by comments, quotes, anchors, block text or flow lists over lines", () => {
    const text = `x-common: &common
  restart: unless-stopped
services:
  "web": # the front
    <<: *common
    command: |
      volumes:
        - ./not-a-mount:/x
    volumes: [
      "./site:/usr/share/nginx/html",   # served
      './conf.d:/etc/nginx/conf.d:ro',
    ]
    environment:
      NOTE: "it's # not a comment"
  'api':
    env_file: *envs
    build: './app' # built here
`
    expect(roles(text).map((r) => [r.service, r.role, r.path])).toEqual([
      ["web", "mount", "/srv/shop/site"],
      ["web", "mount", "/srv/shop/conf.d"],
      ["api", "build", "/srv/shop/app"],
    ])
  })

  test("reads nothing from a file with no services or one that is not compose", () => {
    expect(roles("")).toEqual([])
    expect(roles("just: text\n- and\n  : odd")).toEqual([])
    expect(roles("services: [web]\n")).toEqual([])
  })
})

test("walkPath takes out . and .. as the kernel walks them", () => {
  expect(walkPath("/srv/shop/./a/../b")).toBe("/srv/shop/b")
  expect(walkPath("/../../etc")).toBe("/etc")
  expect(walkPath("/")).toBe("/")
})

test("readTree reads a list at its key's own indentation and a key after it", () => {
  const tree = readTree("a:\n- 1\n- x: 2\n  y: 3\nb: 4\n")
  expect(tree.entries.get("a").items.length).toBe(2)
  expect(tree.entries.get("a").items[1].entries.get("y").value).toBe("3")
  expect(tree.entries.get("b").value).toBe("4")
})

// Reading a file is linear in its length however it is built: each shape here
// would be read once for every place a value could start by a careless rule.
describe("reading a file", () => {
  test("is linear in its length", () => {
    const size = 1 << 19
    for (const text of [
      " ".repeat(size) + "x",
      "services:\n  web:\n    volumes:\n" + "      - ./a:/b\n".repeat(size / 16),
      "a:".repeat(size / 2),
      "a: " + "[".repeat(size),
      "a: " + "{".repeat(size),
      "a: [" + "a, ".repeat(size / 3),
      "- ".repeat(size / 2),
      "${".repeat(size / 2),
      '"'.repeat(size),
      "'".repeat(size),
      " #".repeat(size / 2),
      "a: |\n" + "  x: y\n".repeat(size / 7),
      "services:\n  w:\n    volumes:\n      - " + "${a:".repeat(size / 4),
      "x:\n" + " ".repeat(2) + "- ".repeat(size / 2) + "\n",
      "k: " + "&a !b ".repeat(size / 6),
      "services:\n" + "  s:\n    build: .\n".repeat(size / 20),
    ]) {
      const start = performance.now()
      fileRoles(text, DIR)
      const took = performance.now() - start
      expect([text.slice(0, 12), took < 2000]).toEqual([text.slice(0, 12), true])
    }
  }, 120_000)
})
