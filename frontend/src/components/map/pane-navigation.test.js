import { expect, test } from "bun:test"
import { mapPane, pickMapPane } from "./pane-navigation"

function navigate(path, state, next) {
  const location = new URL(path, "https://dashboard.test")
  const calls = []
  const history = {
    state,
    back: () => calls.push("back"),
    pushState: (state, _, url) => calls.push(["push", state, url.search, url.hash]),
    replaceState: (state, _, url) => calls.push(["replace", state, url.search, url.hash]),
  }
  pickMapPane(next, { location, history })
  return calls
}

test("the list and Inspector share a single step above the map", () => {
  const step = { jdMapPane: true }
  expect(navigate("/databases/map?database=1#here", null, "list")).toEqual([
    ["push", step, "?database=1&pane=list", "#here"],
  ])
  expect(navigate("/databases/map?database=1&pane=list", step, "inspector")).toEqual([
    ["replace", step, "?database=1&pane=inspector", ""],
  ])
  expect(navigate("/map?pane=inspector", step, "inspector")).toEqual([])
  expect(navigate("/map?pane=inspector", step, "map")).toEqual(["back"])
  expect(navigate("/map?pane=list", step, "map")).toEqual(["back"])
})

test("the Map button on a direct link never traverses to an unrelated page", () => {
  expect(navigate("/map?system=home&pane=inspector#view", null, "map")).toEqual([
    ["replace", null, "?system=home", "#view"],
  ])
  expect(navigate("/map?pane=inspector", null, "list")).toEqual([
    ["replace", null, "?pane=list", ""],
  ])
  expect(navigate("/map?system=home", null, "map")).toEqual([])
  expect(mapPane("unknown")).toBe("map")
})
