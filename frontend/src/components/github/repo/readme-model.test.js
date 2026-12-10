import { describe, expect, test } from "bun:test"
import { absoluteReadme, languageShares, overviewCheckouts, overviewChecks } from "./readme-model"

describe("absoluteReadme", () => {
  const at = (source, path) => absoluteReadme(source, "northwind/api", "main", path)
  test("a picture beside the README is GitHub's raw file, a link its page", () => {
    expect(at("![Shot](docs/shot.png)")).toBe(
      "![Shot](https://github.com/northwind/api/raw/main/docs/shot.png)",
    )
    expect(at("See [setup](./docs/setup.md#run).")).toBe(
      "See [setup](https://github.com/northwind/api/blob/main/docs/setup.md#run).",
    )
  })
  test("resolved against the README's own folder, a leading slash from the root", () => {
    expect(at("[up](../LICENSE) [root](/Makefile)", "docs/README.md")).toBe(
      "[up](https://github.com/northwind/api/blob/main/LICENSE) [root](https://github.com/northwind/api/blob/main/Makefile)",
    )
    expect(at("![x](img/a.png)", "docs/README.md")).toBe(
      "![x](https://github.com/northwind/api/raw/main/docs/img/a.png)",
    )
  })
  test("absolute addresses, fragments and climbing out of the repository are left alone", () => {
    const kept = [
      "[site](https://example.net)",
      "[mail](mailto:a@b.c)",
      "[top](#install)",
      "[x](javascript:alert(1))",
      "[far](../../etc/passwd)",
      "[net](//evil.example)",
    ]
    for (const source of kept) expect(at(source)).toBe(source)
  })
  test("a title survives and a branch with a slash is escaped", () => {
    expect(absoluteReadme('[a](b.md "B")', "o/r", "release/1.0")).toBe(
      '[a](https://github.com/o/r/blob/release%2F1.0/b.md "B")',
    )
  })
})

test("languageShares turns bytes into shares, largest first, crumbs dropped", () => {
  expect(
    languageShares({
      languages: [
        { name: "Shell", bytes: 100 },
        { name: "Go", bytes: 899 },
        { name: "Makefile", bytes: 1 },
      ],
    }),
  ).toEqual([
    { name: "Go", share: 0.899 },
    { name: "Shell", share: 0.1 },
    { name: "Makefile", share: 0.001 },
  ])
  expect(languageShares({ languages: [] })).toEqual([])
  expect(languageShares(undefined)).toEqual([])
})

describe("overviewChecks", () => {
  const run = (id, workflowId, branch = "main") => ({ id, workflowId, branch })
  test("each workflow's newest run on the branch, in GitHub's order", () => {
    const runs = [run(9, 1), run(8, 2, "feature"), run(7, 1), run(6, 2), run(5, 3)]
    expect(overviewChecks(runs, "main").map((r) => r.id)).toEqual([9, 6, 5])
  })
  test("a few workflows at most", () => {
    const runs = [1, 2, 3, 4, 5, 6].map((n) => run(n, n))
    expect(overviewChecks(runs, "main")).toHaveLength(4)
    expect(overviewChecks([], "main")).toEqual([])
  })
})

describe("overviewCheckouts", () => {
  const checkout = (path, worktree) => ({ path, worktree, main: worktree ? "/srv/a" : undefined })
  test("the checkouts first, then a few worktrees, the rest counted into the main one", () => {
    const all = [
      checkout("/srv/a"),
      ...["w1", "w2", "w3", "w4", "w5"].map((name) => checkout(`/srv/${name}`, true)),
    ]
    const { shown, more } = overviewCheckouts(all)
    expect(shown.map((c) => c.path)).toEqual(["/srv/a", "/srv/w1", "/srv/w2", "/srv/w3"])
    expect(more).toEqual({ count: 2, main: "/srv/a" })
  })
  test("nothing counted when every worktree is named", () => {
    expect(overviewCheckouts([checkout("/srv/a"), checkout("/srv/w1", true)]).more).toBeUndefined()
  })
})
