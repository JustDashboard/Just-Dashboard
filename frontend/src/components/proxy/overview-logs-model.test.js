import { expect, test } from "bun:test"
import { edgeLogViews } from "./overview-logs-model"

test("a host with nginx reads requests, errors and its files", () => {
  expect(edgeLogViews({ nginx: true }, [{}])).toEqual(["requests", "errors", "files"])
})

test("the Docker Caddy ingress alone has requests and its container, no nginx errors", () => {
  expect(edgeLogViews({ nginx: false, ingressContainer: "jd-ingress" }, [{}])).toEqual([
    "requests",
    "files",
  ])
})

test("a host Caddy keeps no request record the dashboard reads", () => {
  expect(edgeLogViews({ nginx: false }, [{}])).toEqual(["files"])
})

test("nothing to read draws no view", () => {
  expect(edgeLogViews({ nginx: false }, [])).toEqual([])
  expect(edgeLogViews({ nginx: false }, undefined)).toEqual([])
})
