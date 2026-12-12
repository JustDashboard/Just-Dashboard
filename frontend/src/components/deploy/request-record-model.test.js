import { describe, expect, test } from "bun:test"
import {
  agentVersions,
  instantKey,
  olderThan,
  queryParams,
  unreadSites,
  urlOf,
  utcWords,
} from "./request-record-model"

describe("urlOf", () => {
  test("writes the scheme the connection used", () => {
    const entry = { host: "example.com", path: "/a", query: "b=1", tls: true }
    expect(urlOf(entry)).toBe("https://example.com/a?b=1")
    expect(urlOf({ ...entry, tls: false })).toBe("http://example.com/a?b=1")
  })

  test("says nothing without a host", () => {
    expect(urlOf({ path: "/a" })).toBeUndefined()
  })
})

describe("queryParams", () => {
  test("decodes each parameter and keeps a broken one as sent", () => {
    expect(queryParams("q=a+b%21&flag&bad=%&&x=")).toEqual([
      ["q", "a b!"],
      ["flag", ""],
      ["bad", "%"],
      ["x", ""],
    ])
    expect(queryParams(undefined)).toEqual([])
  })
})

describe("agentVersions", () => {
  test("reads Safari on iOS", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1"
    expect(agentVersions(ua)).toEqual({ client: "26.6.1", system: "18.7" })
  })

  test("gives no system version for Chrome's frozen Android one", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36"
    expect(agentVersions(ua)).toEqual({ client: "140.0.0.0", system: undefined })
  })

  test("versions a program by its first token", () => {
    expect(agentVersions("curl/8.5.0")).toEqual({ client: "8.5.0" })
    expect(agentVersions("monitor")).toEqual({ client: undefined })
  })
})

describe("olderThan", () => {
  test("orders instants whose fractions differ in length", () => {
    expect(instantKey("2026-01-02T03:04:05Z") < instantKey("2026-01-02T03:04:05.1Z")).toBe(true)
  })

  test("asks from the oldest instant and counts the rows that share it", () => {
    const at = (time) => ({ time })
    expect(
      olderThan([
        at("2026-01-02T03:04:06Z"),
        at("2026-01-02T03:04:05Z"),
        at("2026-01-02T03:04:05.000000001Z"),
        at("2026-01-02T03:04:05Z"),
      ]),
    ).toEqual({ before: "2026-01-02T03:04:05Z", skip: 2 })
    expect(olderThan([])).toBeUndefined()
  })
})

describe("utcWords", () => {
  test("writes the instant to the millisecond", () => {
    expect(utcWords("2026-01-02T03:04:05.678Z")).toBe("2026-01-02 03:04:05.678 UTC")
    expect(utcWords("nonsense")).toBe("—")
  })
})

describe("unreadSites", () => {
  const site = (name, overrides = {}) => ({
    site: name,
    engine: "nginx",
    status: "available",
    requests: 0,
    ...overrides,
  })

  test("names each site left out as the page names it, with its reason", () => {
    const labels = { "shop.conf": "shop.example.com", "just-dashboard-blog": "blog.example.org" }
    const note = unreadSites(
      [
        site("shop.conf", { status: "unavailable", reason: "Its access log is off." }),
        site("just-dashboard-blog", { status: "unavailable" }),
        site("api.conf"),
      ],
      (name) => labels[name] ?? name,
    )
    expect(note).toEqual({
      text: "2 of 3 sites not in this record",
      title: "shop.example.com: Its access log is off.\nblog.example.org: no record",
    })
  })

  test("says nothing where every site was read, or for one route's record", () => {
    expect(unreadSites([site("api.conf")])).toBeUndefined()
    expect(unreadSites(undefined)).toBeUndefined()
    // Without a label the file's name is what there is to say.
    expect(unreadSites([site("a.conf", { status: "unavailable" })])?.title).toBe(
      "a.conf: no record",
    )
  })
})
