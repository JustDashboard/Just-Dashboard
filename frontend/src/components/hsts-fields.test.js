import { expect, test } from "bun:test"
import {
  HSTS_DEFAULT_MAX_AGE,
  HSTS_MAX_AGES,
  HSTS_PRELOAD_MAX_AGE,
  withPreload,
} from "./hsts-fields-model"

test("the default and preload minimum each match one of the shared lifetimes", () => {
  expect(HSTS_MAX_AGES.map((age) => age.value)).toEqual([
    300,
    86400,
    2592000,
    HSTS_DEFAULT_MAX_AGE,
    HSTS_PRELOAD_MAX_AGE,
    63072000,
  ])
  expect(HSTS_DEFAULT_MAX_AGE).toBe(15552000)
  expect(HSTS_PRELOAD_MAX_AGE).toBe(31536000)
})

test("preload raises only short lifetimes and leaves the form's prior value untouched", () => {
  for (const maxAge of [undefined, 0, 300, 14400, 15552000, 31536000, 40000000, 63072000]) {
    const prior = Object.freeze({ maxAge, includeSubDomains: false })
    const confirmed = withPreload(prior)
    expect(confirmed).toEqual({
      maxAge: Math.max(maxAge ?? 0, 31536000),
      includeSubDomains: true,
      preload: true,
    })
    expect(withPreload(confirmed)).toEqual(confirmed)
  }
})
