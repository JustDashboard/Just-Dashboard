import { describe, expect, test } from "bun:test"
import {
  dotenv,
  ENV_MASK,
  envGroups,
  envMatches,
  hasUrlPassword,
  isSecretEnvKey,
  isSecretFlag,
  isSecretLabel,
  maskCredentials,
  maskWords,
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

  test("a URL's password makes a value a credential, whatever its name", () => {
    const [url, reference, plain] = envGroups([
      "BROKER_URL=amqp://jobs:queue-pass@mq:5672//",
      "CACHE_URL=redis://:${CACHE_PASSWORD}@cache:6379",
      "UPSTREAM=https://upstream.example.test/api",
    ]).own
    expect(url.secret).toBe(true)
    expect(envMatches(url, "queue-pass", false)).toBe(false)
    expect(reference.secret).toBe(false)
    expect(plain.secret).toBe(false)
  })

  test("whatever the server withheld is withheld, whatever its name", () => {
    const [row] = envGroups([`BROKER_URL=${REDACTED_ENV_VALUE}`]).own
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

  test("quotes a value so a .env reads it back as it is", () => {
    expect(dotenv(own, () => false)).toContain("GREETING='hello world'\n")
    expect(dotenv(own, () => false)).toContain("N8N_HOST=automations.example.test\n")
    const rows = envGroups([
      "JOIN=a=b=c",
      'MOTD=say "hi"\\n',
      "PRICE=costs $5 #today",
      'QUOTE=it\'s "fine" at $HOME\\x',
      "LINES=one\ntwo",
    ]).own
    expect(dotenv(rows, () => false)).toBe(
      [
        "JOIN=a=b=c",
        // Single quotes are taken literally: no escape, no `$` filled in.
        "MOTD='say \"hi\"\\n'",
        "PRICE='costs $5 #today'",
        'QUOTE="it\'s \\"fine\\" at \\$HOME\\\\x"',
        'LINES="one\\ntwo"',
        "",
      ].join("\n"),
    )
  })

  test("a withheld value stays masked even when revealed", () => {
    const rows = envGroups([`API_TOKEN=${REDACTED_ENV_VALUE}`]).own
    expect(dotenv(rows, () => true)).toBe(`API_TOKEN=${ENV_MASK}\n`)
  })

  test("nothing is an empty file", () => {
    expect(dotenv([], () => false)).toBe("")
  })
})

describe("credentials on a command line and in labels", () => {
  test("a flag that takes a credential, and not one that names a file or a mode", () => {
    for (const flag of ["--password", "--requirepass", "--api-key", "-token", "--db-pass"])
      expect(isSecretFlag(flag)).toBe(true)
    for (const flag of ["--access-log", "--auth-mode", "--key-file", "--port", "--passthrough"])
      expect(isSecretFlag(flag)).toBe(false)
  })

  test("masks the value in each form a command writes it", () => {
    expect(maskCredentials("app --password=s3cret --port 80", "•").text).toBe(
      "app --password=• --port 80",
    )
    expect(maskCredentials("app --token 's3 cret' -v", "•").text).toBe("app --token '•' -v")
    expect(maskCredentials('["app", "--api-key", "abc"]', "•").text).toBe(
      '["app", "--api-key", "•"]',
    )
    // A flag with no value of its own leaves the next flag alone.
    expect(maskCredentials("app --password --verbose", "•").masked).toBe(0)
    expect(maskCredentials("app --password $DB_PASSWORD", "•").masked).toBe(0)
    expect(maskWords(["app", "--requirepass", "s3cret", "--port", "80"], "•")).toEqual({
      words: ["app", "--requirepass", "•", "--port", "80"],
      masked: 1,
    })
  })

  test("a URL's password runs to the last @ before the host", () => {
    expect(maskCredentials("postgres://app:p@ss@db:5432/app", "•").text).toBe(
      "postgres://app:•@db:5432/app",
    )
    expect(hasUrlPassword("https://user@example.test/")).toBe(false)
    expect(hasUrlPassword("postgres://app:${PG_PASSWORD}@db/app")).toBe(false)
  })

  test("a label is a credential by a part of its name, not by a word inside one", () => {
    expect(isSecretLabel("traefik.http.middlewares.auth.basicauth.users")).toBe(true)
    expect(isSecretLabel("app.webhook.secret")).toBe(true)
    expect(isSecretLabel("org.opencontainers.image.authors")).toBe(false)
    expect(isSecretLabel("com.docker.compose.config-hash")).toBe(false)
  })
})
