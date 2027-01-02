import { expect, test } from "bun:test"
import { monoBreaks } from "./mono-breaks"

test("a path breaks after its slashes and keeps its leading one on the first word", () => {
  expect(monoBreaks("/etc/just-dashboard/network/links.batch")).toEqual([
    "/etc/",
    "just-dashboard/",
    "network/",
    "links.",
    "batch",
  ])
})

test("a unit's name breaks at its dot, never inside a word", () => {
  expect(monoBreaks("just-dashboard-network.service")).toEqual([
    "just-dashboard-network.",
    "service",
  ])
})

test("an address breaks after each colon, and a run of separators stays whole", () => {
  expect(monoBreaks("2001:db8::1")).toEqual(["2001:", "db8::", "1"])
  expect(monoBreaks("http://just-dashboard-ingress:80")).toEqual([
    "http://",
    "just-dashboard-ingress:",
    "80",
  ])
})

test("an account, a subject and a query break after what joins their parts", () => {
  expect(monoBreaks("deploy@example.com")).toEqual(["deploy@", "example.", "com"])
  expect(monoBreaks("CN=app.example.com,C=US")).toEqual([
    "CN=",
    "app.",
    "example.",
    "com,",
    "C=",
    "US",
  ])
  expect(monoBreaks("/shop?sslmode=require&pool=5")).toEqual([
    "/shop?",
    "sslmode=",
    "require&",
    "pool=",
    "5",
  ])
})

test("a digest stays with the word that names it", () => {
  const digest = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
  expect(monoBreaks(`sha256:${digest}`)).toEqual([`sha256:${digest}`])
  expect(monoBreaks(`caddy@sha256:${digest}`)).toEqual(["caddy@", `sha256:${digest}`])
  expect(monoBreaks("A1:B2:C3")).toEqual(["A1:", "B2:", "C3"])
})

test("the pieces join to the value again", () => {
  for (const value of ["", "/", "a", "10.0.0.1/24", "::1", "a.b.", "//x", "?a=1&b"]) {
    expect(monoBreaks(value).join("")).toBe(value)
  }
})
