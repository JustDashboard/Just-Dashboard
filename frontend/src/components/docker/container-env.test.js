import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  CLIENT_PASSWORD_FLAGS,
  dotenv,
  ENV_MASK,
  envGroups,
  envMatches,
  hasUrlPassword,
  isSecretEnvKey,
  isSecretFlag,
  isSecretLabel,
  maskCredentials,
  maskLabelValue,
  maskWords,
  REDACTED_ENV_VALUE,
  SECRET_ENV_HINTS,
  SECRET_FLAG_HINTS,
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
    // A flow list's two quoted items are the compose block's to read
    // (maskComposeLines); a line read here never takes one item for another's
    // value.
    expect(maskCredentials('["redis-cli", "-a", "TOKEN=", "x"]', "•").masked).toBe(0)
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

// The server withholds below system.admin what this file masks on screen
// (backend/internal/dockerx/redact_command.go); both suites run one set of
// vectors and compare their lists with it, so a rule that drifts on either
// side fails here or in Go.
const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../../backend/internal/dockerx/testdata/credentials.json"),
    "utf8",
  ),
)

describe("the shared credential vectors", () => {
  test("the lists are the server's", () => {
    expect(vectors.mask).toBe(REDACTED_ENV_VALUE)
    expect(SECRET_ENV_HINTS).toEqual(vectors.envHints)
    expect(SECRET_FLAG_HINTS).toEqual(vectors.flagHints)
    expect(CLIENT_PASSWORD_FLAGS).toEqual(vectors.clients)
  })

  test("there are enough of them to mean something", () => {
    expect(vectors.words.length + vectors.texts.length + vectors.labels.length).toBeGreaterThan(60)
  })

  test("flags", () => {
    for (const flag of vectors.flags.secret)
      expect([flag, isSecretFlag(flag)]).toEqual([flag, true])
    for (const flag of vectors.flags.plain)
      expect([flag, isSecretFlag(flag)]).toEqual([flag, false])
  })

  test("environment variables", () => {
    for (const { name, value, secret } of vectors.env) {
      const [row] = envGroups([`${name}=${value}`]).own
      expect([name, value, row.secret]).toEqual([name, value, secret])
    }
  })

  for (const vector of vectors.words)
    test(`words: ${vector.name}`, () => {
      expect(maskWords(vector.words, vectors.mask)).toEqual({
        words: vector.out,
        masked: vector.masked,
      })
    })

  for (const vector of vectors.texts)
    test(`text: ${vector.name}`, () => {
      expect(maskCredentials(vector.text, vectors.mask)).toEqual({
        text: vector.out,
        masked: vector.masked,
      })
    })

  test("there are enough URLs to mean something", () => {
    expect(vectors.urls.length).toBeGreaterThanOrEqual(30)
  })

  for (const vector of vectors.urls)
    test(`url: ${vector.name}`, () => {
      const read = maskCredentials(vector.text, vectors.mask)
      expect(read).toEqual({ text: vector.out, masked: vector.masked })
      expect(hasUrlPassword(vector.text)).toBe(vector.masked > 0)
      // What was hidden is hidden for good: read again, nothing is.
      expect(maskCredentials(read.text, vectors.mask)).toEqual({ text: read.text, masked: 0 })
    })

  for (const vector of vectors.labels)
    test(`label: ${vector.name}`, () => {
      expect(maskLabelValue(vector.label, vector.value, vectors.mask)).toEqual({
        text: vector.out,
        masked: vector.masked,
      })
    })
})

describe("what the server withheld", () => {
  test("is neither masked again nor counted for Reveal", () => {
    const words = ["redis-server", "--requirepass", REDACTED_ENV_VALUE, "--port", "6379"]
    expect(maskWords(words, ENV_MASK)).toEqual({ words, masked: 0 })
    const line = `sh -c "PGPASSWORD=${REDACTED_ENV_VALUE} pg_dump -h db"`
    expect(maskCredentials(line, ENV_MASK)).toEqual({ text: line, masked: 0 })
    expect(maskCredentials(`redis://:${REDACTED_ENV_VALUE}@cache`, ENV_MASK).masked).toBe(0)
    expect(maskLabelValue("app.webhook.secret", REDACTED_ENV_VALUE, ENV_MASK).masked).toBe(0)
  })
})

// Reading a value is linear in its length, however it is built: each shape
// here was once, or would be with a careless rule, read once for every place
// a value could start. The server holds the same shapes to the same bound
// (redact_value_test.go).
describe("reading a value", () => {
  test("is linear in its length", () => {
    const size = 1 << 19
    for (const value of [
      "a://".repeat(size / 4) + "@x",
      "a:".repeat(size / 2) + "@",
      "://".repeat(size / 3),
      "a://b/".repeat(size / 6) + "@",
      "@".repeat(size),
      "x:$A".repeat(size / 4) + "@",
      "=a:".repeat(size / 3) + "@",
      "=//a".repeat(size / 4) + "@",
      "=//".repeat(size / 3) + "@",
      ",//a:".repeat(size / 5),
      "a=".repeat(size / 2),
      "-a=".repeat(size / 3),
      "--x=a=".repeat(size / 6),
      '"-a '.repeat(size / 4),
      '--password "'.repeat(size / 12),
      "redis-cli " + "-a ".repeat(size / 3),
      "Authorization: Bearer ".repeat(size / 22),
      "'Cookie: a=1; ".repeat(size / 14),
      '{"password":"\\'.repeat(size / 14),
      '\\"token\\":\\"'.repeat(size / 12),
      '"a: '.repeat(size / 4),
      "password: ".repeat(size / 10),
      'PASSWORD="\\'.repeat(size / 11),
    ]) {
      const start = performance.now()
      hasUrlPassword(value)
      maskCredentials(value, ENV_MASK)
      maskWords(["redis-cli", value], ENV_MASK)
      maskLabelValue("com.example.value", value, ENV_MASK)
      const took = performance.now() - start
      expect([value.slice(0, 12), took < 5000]).toEqual([value.slice(0, 12), true])
    }
  }, 120_000)
})
