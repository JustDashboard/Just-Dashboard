import { describe, expect, test } from "bun:test"
import {
  healthOf,
  maskComposeLines,
  readDraft,
  readSettings,
  serviceExcerpt,
  shellLine,
  stopWaitLine,
  yamlPieces,
} from "./container-settings"
import { REDACTED_ENV_VALUE } from "./container-env"
import { MASK } from "./inspect"

const ID = "f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5"
const detail = { id: ID }

describe("readSettings", () => {
  test("leaves Docker's own answers unsaid", () => {
    const read = readSettings(
      {
        Config: {
          WorkingDir: "/",
          Hostname: ID.slice(0, 12),
          StopSignal: "SIGTERM",
          Labels: {},
          Entrypoint: ["/usr/bin/dumb-init", "--"],
          Cmd: ["extra/entrypoint.sh"],
        },
        HostConfig: {
          Memory: 0,
          MemorySwap: 0,
          ShmSize: 64 * 1024 * 1024,
          NetworkMode: "bridge",
          LogConfig: { Type: "json-file", Config: {} },
        },
      },
      detail,
    )
    expect(read.command).toBe("/usr/bin/dumb-init -- extra/entrypoint.sh")
    expect(read.runs).toEqual([])
    expect(read.limits).toEqual([])
    expect(read.network).toEqual([])
    expect(read.security).toEqual([])
    expect(read.logging).toBeUndefined()
    expect(read.health).toBeUndefined()
    expect(read.labels).toEqual([])
  })

  test("says what was chosen, in tone where it widens the container's reach", () => {
    const read = readSettings(
      {
        Config: {
          WorkingDir: "/app",
          User: "node",
          StopSignal: "SIGINT",
          Labels: {
            "com.docker.compose.project": "shop",
            "org.opencontainers.image.title": "Uptime Kuma",
            "app.tier": "ops",
          },
        },
        HostConfig: {
          Init: true,
          Memory: 512 * 1024 * 1024,
          MemorySwap: 1024 * 1024 * 1024,
          NanoCpus: 1_500_000_000,
          PidsLimit: 256,
          ShmSize: 256 * 1024 * 1024,
          NetworkMode: "host",
          Privileged: true,
          CapAdd: ["NET_ADMIN"],
          CapDrop: ["ALL"],
          ReadonlyRootfs: true,
          PidMode: "host",
          LogConfig: { Type: "json-file", Config: { "max-size": "10m", "max-file": "3" } },
        },
      },
      detail,
    )
    expect(read.runs.map((f) => [f.label, f.value])).toEqual([
      ["Working dir", "/app"],
      ["User", "node"],
      ["Stop signal", "SIGINT"],
      ["Init", "tini as PID 1"],
    ])
    // Swap at twice the memory is Docker's default and stays unsaid.
    expect(read.limits.map((f) => [f.label, f.value])).toEqual([
      ["Memory", "512.0 MB"],
      ["CPUs", "1.5"],
      ["Processes", "256"],
      ["Shared memory", "256.0 MB"],
    ])
    expect(read.network).toEqual([
      { label: "Mode", value: "host — the server's own network", tone: "warning" },
    ])
    expect(read.security.map((f) => [f.label, f.tone])).toEqual([
      ["Privileged", "danger"],
      ["Capabilities", "warning"],
      ["Dropped", undefined],
      ["Processes", "warning"],
      ["Root filesystem", undefined],
    ])
    expect(read.logging?.value).toBe("json-file · max-size 10m · max-file 3")
    expect(read.labels).toEqual([
      ["app.tier", "ops"],
      ["org.opencontainers.image.title", "Uptime Kuma"],
    ])
  })

  test("reads the command from the document, quoted as a shell would take it", () => {
    const read = readSettings(
      { Config: { Entrypoint: null, Cmd: ["sh", "-c", "npm run start && echo it's up"] } },
      detail,
    )
    expect(read.command).toBe("sh -c 'npm run start && echo it'\\''s up'")
    // A document without a command says none, rather than throwing.
    expect(readSettings({}, detail).command).toBe("")
  })

  test("a swap limit somebody chose, and unlimited swap, are said", () => {
    const at = (swap) =>
      readSettings({ HostConfig: { Memory: 512 * 1024 * 1024, MemorySwap: swap } }, detail).limits
    expect(at(768 * 1024 * 1024).map((f) => f.label)).toEqual(["Memory", "Memory + swap"])
    expect(at(-1).find((f) => f.label === "Swap")?.value).toBe("unlimited")
  })

  test("a memory limit lifted in place is no limit", () => {
    // What the backend's NoLimit update sets, since Docker's update has no "none".
    const lifted = readSettings(
      { HostConfig: { Memory: 2 ** 62, MemorySwap: 2 ** 63 - 4096, CpuQuota: -1 } },
      detail,
    ).limits
    expect(lifted.map((f) => f.label)).toEqual([])
  })

  test("a processor limit is the backend's reading, which knows the machine's cores", () => {
    // A --cpus lifted in place is every core: the backend reads it as none
    // and sends no cpuLimit; read from the document alone it was "12".
    const every = { HostConfig: { NanoCpus: 12e9 } }
    const cores = (d) => readSettings(every, d).limits.find((f) => f.label === "CPUs")?.value
    expect(cores({ ...detail, inspected: true })).toBeUndefined()
    expect(cores({ ...detail, inspected: true, cpuLimit: 1.5 })).toBe("1.5")
    // Without the backend's reading, the document's own figure.
    expect(cores(detail)).toBe("12")
  })
})

describe("healthOf", () => {
  test("drops Docker's markers and gives the rhythm with its defaults", () => {
    expect(healthOf({ Test: ["CMD-SHELL", "curl -f http://localhost/"] })).toEqual({
      disabled: false,
      command: "curl -f http://localhost/",
      shell: true,
      rhythm: "every 30s · 30s timeout · 3 tries",
    })
    expect(
      healthOf({
        Test: ["CMD", "wget", "-q", "--spider", "http://localhost:3001"],
        Interval: 60e9,
        Timeout: 5e9,
        Retries: 1,
        StartPeriod: 90e9,
      }),
    ).toEqual({
      disabled: false,
      command: "wget -q --spider http://localhost:3001",
      shell: false,
      rhythm: "every 1m · 5s timeout · 1 try · 1m 30s to start",
    })
    expect(healthOf({ Test: ["CMD", "sh", "-c", "pg_isready -U app"] }).command).toBe(
      "sh -c 'pg_isready -U app'",
    )
    expect(healthOf({ Test: ["NONE"] })).toEqual({ disabled: true })
    expect(healthOf(undefined)).toBeUndefined()
    expect(healthOf({ Test: [] })).toBeUndefined()
  })
})

const COMPOSE = `name: automations
services:
  n8n:
    image: docker.n8n.io/n8nio/n8n:1.98.2 # pinned
    environment:
      N8N_HOST: automations.example.test
      DB_POSTGRESDB_PASSWORD: correct-horse-battery
    # the runner reaches it here
    ports:
      - "127.0.0.1:5678:5678"

  # the database
  postgres:
    image: postgres:16-alpine
    environment:
      - POSTGRES_PASSWORD=correct-horse-battery
      - POSTGRES_DB=n8n
volumes:
  n8n_data:
`

describe("serviceExcerpt", () => {
  test("cuts one service's block, its trailing blanks and comments left to the next", () => {
    const n8n = serviceExcerpt(COMPOSE, "n8n")
    expect(n8n?.start).toBe(3)
    expect(n8n?.lines[0]).toBe("  n8n:")
    expect(n8n?.lines.at(-1)).toBe('      - "127.0.0.1:5678:5678"')
    const postgres = serviceExcerpt(COMPOSE, "postgres")
    expect(postgres?.start).toBe(13)
    expect(postgres?.lines.at(-1)).toBe("      - POSTGRES_DB=n8n")
  })

  test("a comment at any indent stays inside the block it sits in", () => {
    const file = [
      "x-common: &common",
      "  restart: always",
      "services:",
      "  api:",
      "    <<: *common",
      "    image: api:1",
      "# kept off while the port is in use",
      '#   ports: ["80:80"]',
      "    environment:",
      "      LOG_LEVEL: debug",
      "  web:",
      "    extends: { service: api }",
    ].join("\n")
    const api = serviceExcerpt(file, "api")
    expect(api?.start).toBe(4)
    expect(api?.lines.at(-1)).toBe("      LOG_LEVEL: debug")
    expect(api?.lines).toContain("    <<: *common")
    const web = serviceExcerpt(file, "web")
    expect(web?.start).toBe(11)
    expect(web?.lines).toEqual(["  web:", "    extends: { service: api }"])
    // Line endings written on Windows read the same.
    expect(serviceExcerpt(file.replaceAll("\n", "\r\n"), "web")?.start).toBe(11)
  })

  test("a key under a service is never taken for a service", () => {
    expect(serviceExcerpt(COMPOSE, "image")).toBeUndefined()
    expect(serviceExcerpt(COMPOSE, "redis")).toBeUndefined()
    expect(serviceExcerpt("version: '3'\n", "n8n")).toBeUndefined()
  })
})

describe("maskComposeLines", () => {
  test("masks credential-shaped values in maps and lists, and nothing else", () => {
    const { lines, masked } = maskComposeLines(serviceExcerpt(COMPOSE, "n8n").lines)
    expect(masked).toBe(1)
    expect(lines).toContain(`      DB_POSTGRESDB_PASSWORD: ${MASK}`)
    expect(lines).toContain("      N8N_HOST: automations.example.test")
    const list = maskComposeLines(serviceExcerpt(COMPOSE, "postgres").lines)
    expect(list.masked).toBe(1)
    expect(list.lines).toContain(`      - POSTGRES_PASSWORD=${MASK}`)
    expect(list.lines.join("\n")).not.toContain("correct-horse-battery")
  })

  test("masks a URL's password, a flag's credential, a labelled one and a block scalar", () => {
    const { lines, masked } = maskComposeLines([
      "  worker:",
      "    command: redis-server --requirepass s3cret-pass --appendonly yes",
      '    entrypoint: ["celery", "--broker", "amqp://jobs:queue-pass@mq:5672//"]',
      "    healthcheck:",
      '      test: ["CMD", "app", "--api-key", "abc-key-123"]',
      "    environment:",
      "      BROKER_URL: redis://:url-pass@redis:6379/0",
      "      TLS_PRIVATE_KEY: |",
      "        -----BEGIN KEY-----",
      "        block-secret",
      "",
      "      DB_PASSWORD: ${DB_PASSWORD}",
      "      LOG_LEVEL: debug",
      "    labels:",
      "      - traefik.http.middlewares.auth.basicauth.users=admin:$$apr1$$hash",
      "      - org.opencontainers.image.authors=Example Team",
      "    command:",
      "      - --requirepass",
      "      - list-pass",
      "      - --port",
      "      - '6379'",
    ])
    const text = lines.join("\n")
    for (const secret of [
      "s3cret-pass",
      "queue-pass",
      "abc-key-123",
      "url-pass",
      "block-secret",
      "BEGIN KEY",
      "apr1",
      "list-pass",
    ])
      expect(text).not.toContain(secret)
    expect(masked).toBe(7)
    // The line numbers are the file's: nothing is added or taken away.
    expect(lines).toHaveLength(21)
    expect(lines[1]).toBe(`    command: redis-server --requirepass ${MASK} --appendonly yes`)
    expect(lines[6]).toBe(`      BROKER_URL: redis://:${MASK}@redis:6379/0`)
    expect(lines[7]).toBe("      TLS_PRIVATE_KEY: |")
    // What only names a variable, and what is not a credential, stay as written.
    expect(text).toContain("DB_PASSWORD: ${DB_PASSWORD}")
    expect(text).toContain("LOG_LEVEL: debug")
    expect(text).toContain("image.authors=Example Team")
    expect(text).toContain("- '6379'")
  })

  test("masks a named client's password, as an item or in one line", () => {
    const { lines, masked } = maskComposeLines([
      "  cache:",
      "    healthcheck:",
      '      test: ["CMD", "redis-cli", "-a", "flow-pass", "ping"]',
      "  db:",
      "    healthcheck:",
      '      test: ["CMD-SHELL", "mysqladmin ping -uroot -pline-pass"]',
      "    command:",
      "      - redis-cli",
      "      - -a",
      "      - block-pass",
      "      - -p",
      "      - '6379'",
    ])
    const text = lines.join("\n")
    for (const secret of ["flow-pass", "line-pass", "block-pass"])
      expect(text).not.toContain(secret)
    expect(masked).toBe(3)
    expect(lines[2]).toBe(`      test: ["CMD", "redis-cli", "-a", "${MASK}", "ping"]`)
    expect(lines[5]).toBe(`      test: ["CMD-SHELL", "mysqladmin ping -uroot -p${MASK}"]`)
    // redis-cli's -p is its port.
    expect(lines[11]).toBe("      - '6379'")
  })

  test("leaves a flag's value in a list alone when no client names it", () => {
    const line = '    command: ["server", "-a", "eth0", "-p", "8080"]'
    expect(maskComposeLines([line])).toEqual({ lines: [line], masked: 0 })
  })
})

describe("shellLine", () => {
  test("quotes only the words a shell would split or read", () => {
    expect(shellLine(["nginx", "-g", "daemon off;"])).toBe("nginx -g 'daemon off;'")
    expect(shellLine(["echo", ""])).toBe("echo ''")
    expect(shellLine(["/docker-entrypoint.sh", "--port=5678"])).toBe(
      "/docker-entrypoint.sh --port=5678",
    )
  })

  test("prints what the server withheld as it was sent, not quoted as a word", () => {
    expect(shellLine(["redis-server", "--requirepass", REDACTED_ENV_VALUE])).toBe(
      `redis-server --requirepass ${REDACTED_ENV_VALUE}`,
    )
  })
})

describe("yamlPieces", () => {
  test("a key, its value and a comment take their own kinds", () => {
    expect(yamlPieces("    image: postgres:16 # pinned")).toEqual([
      { text: "    ", kind: "punct" },
      { text: "image", kind: "key" },
      { text: ": ", kind: "punct" },
      { text: "postgres:16", kind: "value" },
      { text: " # pinned", kind: "comment" },
    ])
    expect(yamlPieces('      - "127.0.0.1:5678:5678"')).toEqual([
      { text: "      - ", kind: "punct" },
      { text: '"127.0.0.1:5678:5678"', kind: "value" },
    ])
    expect(yamlPieces("  n8n:").map((p) => p.kind)).toEqual(["punct", "key", "punct"])
    expect(yamlPieces("    # note")).toEqual([{ text: "    # note", kind: "comment" }])
  })
})

describe("readDraft", () => {
  const original = { name: "uptime-kuma", image: "louislam/uptime-kuma:1", limits: {}, start: true }
  test("takes a specification that keeps the name, an image and limits", () => {
    expect(
      readDraft(JSON.stringify({ ...original, image: "louislam/uptime-kuma:2" }), original),
    ).toEqual({ spec: { ...original, image: "louislam/uptime-kuma:2" } })
  })
  test("refuses, in one line, what the server would", () => {
    expect(readDraft("{", original).error).toStartWith("Not valid JSON")
    expect(readDraft("[]", original).error).toBe("The specification is one JSON object.")
    expect(readDraft(JSON.stringify({ ...original, image: " " }), original).error).toBe(
      "An image is required.",
    )
    expect(readDraft(JSON.stringify({ ...original, limits: undefined }), original).error).toBe(
      "Limits are required; {} for none.",
    )
    expect(readDraft(JSON.stringify({ ...original, name: "kuma" }), original).error).toBe(
      "Keep the name uptime-kuma; rename it from the header.",
    )
  })
  test("keeps whether the container runs, which the replacement keeps", () => {
    expect(readDraft(JSON.stringify({ ...original, start: false }), original).error).toBe(
      "Keep start as true; a replacement runs as the container does. Start or stop it from the header.",
    )
    const stopped = { ...original, start: false }
    expect(readDraft(JSON.stringify(stopped), stopped)).toEqual({ spec: stopped })
  })
})

describe("stopWaitLine", () => {
  test("says nothing of a stop of a minute or less", () => {
    for (const seconds of [undefined, 0, 10, 30, 60]) expect(stopWaitLine(seconds)).toBeUndefined()
  })
  test("says how long a long stop is given, up to the replacement's own deadline", () => {
    expect(stopWaitLine(90)).toBe("It is given up to 90 seconds to stop, as it asks.")
    expect(stopWaitLine(600)).toBe("It is given up to 10 minutes to stop, as it asks.")
    expect(stopWaitLine(840)).toBe("It is given up to 14 minutes to stop, as it asks.")
    expect(stopWaitLine(-1)).toBe(
      "It asks to be waited for as long as it takes to stop, and is given up to 14 minutes.",
    )
  })
  test("does not say a stop is given what it asks when it asks for more than the deadline allows", () => {
    expect(stopWaitLine(900)).toBe("It asks for 15 minutes to stop, and is given up to 14 minutes.")
    expect(stopWaitLine(3600)).toBe(
      "It asks for 60 minutes to stop, and is given up to 14 minutes.",
    )
    expect(stopWaitLine(86400)).toBe("It asks for 24 hours to stop, and is given up to 14 minutes.")
  })
})
