import { describe, expect, test } from "bun:test"
import {
  healthOf,
  maskComposeLines,
  readDraft,
  readSettings,
  serviceExcerpt,
  yamlPieces,
} from "./container-settings"
import { MASK } from "./inspect"

const ID = "f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5"
const detail = {
  id: ID,
  entrypoint: ["/usr/bin/dumb-init", "--"],
  command: "extra/entrypoint.sh",
}

describe("readSettings", () => {
  test("leaves Docker's own answers unsaid", () => {
    const read = readSettings(
      {
        Config: { WorkingDir: "/", Hostname: ID.slice(0, 12), StopSignal: "SIGTERM", Labels: {} },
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
})
