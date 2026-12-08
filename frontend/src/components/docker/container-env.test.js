import { describe, expect, test } from "bun:test"
import {
  dotenv,
  ENV_MASK,
  envGroups,
  envMatches,
  isSecretEnvKey,
  REDACTED_ENV_VALUE,
} from "./container-env"

const ENV = [
  "PATH=/usr/local/bin:/usr/bin",
  "NODE_VERSION=20.19.0",
  "N8N_HOST=automations.example.test",
  "DB_POSTGRESDB_PASSWORD=correct-horse-battery",
  "GREETING=hello world",
]

describe("envGroups", () => {
  test("puts the image's unchanged defaults apart from what the container was given", () => {
    const { own, image } = envGroups(ENV, ["PATH", "NODE_VERSION"])
    expect(own.map((row) => row.name)).toEqual(["N8N_HOST", "DB_POSTGRESDB_PASSWORD", "GREETING"])
    expect(image.map((row) => row.name)).toEqual(["PATH", "NODE_VERSION"])
  })

  test("without the server's split every variable is the container's own", () => {
    expect(envGroups(ENV).own).toHaveLength(ENV.length)
    expect(envGroups(ENV).image).toHaveLength(0)
  })

  test("a value the server withheld is a secret with nothing to reveal", () => {
    const [row] = envGroups([`API_TOKEN=${REDACTED_ENV_VALUE}`]).own
    expect(row.secret).toBe(true)
    expect(row.withheld).toBe(true)
  })

  test("the credential list is the server's", () => {
    expect(isSecretEnvKey("DATABASE_URL")).toBe(true)
    expect(isSecretEnvKey("key")).toBe(true)
    expect(isSecretEnvKey("N8N_HOST")).toBe(false)
  })
})

describe("envMatches", () => {
  const { own } = envGroups(ENV)
  const secret = own.find((row) => row.name === "DB_POSTGRESDB_PASSWORD")
  const host = own.find((row) => row.name === "N8N_HOST")

  test("a masked value is never searched", () => {
    expect(envMatches(secret, "correct-horse", false)).toBe(false)
    expect(envMatches(secret, "postgresdb", false)).toBe(true)
  })

  test("a revealed value is on screen already, and is searched", () => {
    expect(envMatches(secret, "correct-horse", true)).toBe(true)
  })

  test("names and plain values match regardless of case", () => {
    expect(envMatches(host, "EXAMPLE.test", false)).toBe(true)
    expect(envMatches(host, "n8n_h", false)).toBe(true)
    expect(envMatches(host, "redis", false)).toBe(false)
  })
})

describe("dotenv", () => {
  const { own } = envGroups(ENV)

  test("keeps a credential masked unless it is revealed", () => {
    const text = dotenv(own, () => false)
    expect(text).toContain(`DB_POSTGRESDB_PASSWORD=${ENV_MASK}\n`)
    expect(text).not.toContain("correct-horse")
    expect(dotenv(own, (name) => name === "DB_POSTGRESDB_PASSWORD")).toContain(
      "DB_POSTGRESDB_PASSWORD=correct-horse-battery\n",
    )
  })

  test("quotes a value a .env would split", () => {
    expect(dotenv(own, () => false)).toContain('GREETING="hello world"\n')
    expect(dotenv(own, () => false)).toContain("N8N_HOST=automations.example.test\n")
    const [quoted] = envGroups(['MOTD=say "hi"\\n']).own
    expect(dotenv([quoted], () => false)).toBe('MOTD="say \\"hi\\"\\\\n"\n')
  })

  test("a withheld value stays masked even when revealed", () => {
    const rows = envGroups([`API_TOKEN=${REDACTED_ENV_VALUE}`]).own
    expect(dotenv(rows, () => true)).toBe(`API_TOKEN=${ENV_MASK}\n`)
  })

  test("nothing is an empty file", () => {
    expect(dotenv([], () => false)).toBe("")
  })
})
