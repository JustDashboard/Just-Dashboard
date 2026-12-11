import { describe, expect, test } from "bun:test"
import { parseMarkdown } from "@/lib/markdown"
import { commitChecks, languageShares, overviewCheckout, readmeAddresses } from "./readme-model"

describe("readmeAddresses", () => {
  const G = "https://github.com/northwind/api"
  // Every link, picture and code span the renderer draws from a README, in order.
  const at = (source, path, ref = "main", fullName = "northwind/api") => {
    const out = []
    const runs = (list) => {
      for (const run of list) {
        if (run.t === "link") {
          out.push(["link", run.href])
          runs(run.c)
        } else if (run.t === "image") out.push(["image", run.src])
        else if (run.t === "code") out.push(["code", run.v])
        else if ("c" in run) runs(run.c)
      }
    }
    const blocks = (list) => {
      for (const block of list) {
        if (block.t === "heading" || block.t === "paragraph") runs(block.c)
        else if (block.t === "code") out.push(["code", block.v])
        else if (block.t === "quote") blocks(block.c)
        else if (block.t === "list") block.items.forEach((item) => blocks(item.c))
        else if (block.t === "details") {
          runs(block.summary)
          blocks(block.c)
        } else if (block.t === "table") {
          block.head.forEach(runs)
          block.rows.forEach((row) => row.forEach(runs))
        }
      }
    }
    blocks(parseMarkdown(source, { resolve: readmeAddresses(fullName, ref, path) }))
    return out
  }
  test("a picture beside the README is GitHub's raw file, a link its page", () => {
    expect(at("![Shot](docs/shot.png)")).toEqual([["image", `${G}/raw/main/docs/shot.png`]])
    expect(at("See [setup](./docs/setup.md#run).")).toEqual([
      ["link", `${G}/blob/main/docs/setup.md#run`],
    ])
  })
  test("resolved against the README's own folder, a leading slash from the root", () => {
    expect(at("[up](../LICENSE) [root](/Makefile) ![x](img/a.png)", "docs/README.md")).toEqual([
      ["link", `${G}/blob/main/LICENSE`],
      ["link", `${G}/blob/main/Makefile`],
      ["image", `${G}/raw/main/docs/img/a.png`],
    ])
  })
  test("absolute addresses are kept; fragments, other schemes and climbing out stay words", () => {
    expect(at("[site](https://example.net) [mail](mailto:a@b.c)")).toEqual([
      ["link", "https://example.net"],
      ["link", "mailto:a@b.c"],
    ])
    for (const source of [
      "[top](#install)",
      "[x](javascript:alert(1))",
      "[far](../../etc/passwd)",
      "[up](%2E%2E/x.md)",
      "[net](//evil.example)",
      "![far](../../x.png)",
    ]) {
      expect(at(source)).toEqual([])
    }
  })
  test("a branch with a slash is escaped, and a title is the renderer's to drop", () => {
    expect(at('[a](b.md "B")', undefined, "release/1.0", "o/r")).toEqual([
      ["link", "https://github.com/o/r/blob/release%2F1.0/b.md"],
    ])
  })
  test("a name written escaped is escaped once, and an address may hold one pair of parentheses", () => {
    expect(at("[notes](docs/My%20Notes.md) [odd](%zz.md) [spec](docs/rfc(draft).md)")).toEqual([
      ["link", `${G}/blob/main/docs/My%20Notes.md`],
      ["link", `${G}/blob/main/%25zz.md`],
      ["link", `${G}/blob/main/docs/rfc(draft).md`],
    ])
  })
  test("links side by side are each made whole", () => {
    expect(at("[a](a.md)[b](b.md), ![c](c.png)![d](d.png)")).toEqual([
      ["link", `${G}/blob/main/a.md`],
      ["link", `${G}/blob/main/b.md`],
      ["image", `${G}/raw/main/c.png`],
      ["image", `${G}/raw/main/d.png`],
    ])
  })
  test("a badge is drawn as its picture, a raw file, under a link or an address", () => {
    expect(at("[![CI](docs/ci.svg)](docs/ci.md)")).toEqual([["image", `${G}/raw/main/docs/ci.svg`]])
    expect(at("[![CI](ci.svg)](https://ci.example.net/northwind)")).toEqual([
      ["image", `${G}/raw/main/ci.svg`],
    ])
    expect(at('[<img src="logo.png">](docs/a.md)')).toEqual([["image", `${G}/raw/main/logo.png`]])
  })
  test("the HTML a README is laid out in is made whole too", () => {
    expect(at('<p align="center"><img width="200" src="docs/logo.png" alt="Logo"></p>')).toEqual([
      ["image", `${G}/raw/main/docs/logo.png`],
    ])
    expect(
      at("<a href='CONTRIBUTING.md'>Contributing</a> <video src=\"demo.mp4\"></video>"),
    ).toEqual([
      ["link", `${G}/blob/main/CONTRIBUTING.md`],
      ["image", `${G}/raw/main/demo.mp4`],
    ])
    expect(at('<img src="https://example.net/a.png"><img data-src="a.png">')).toEqual([
      ["image", "https://example.net/a.png"],
    ])
  })
  // Code is whatever the renderer draws as code, so there is no second reading of the text
  // to disagree with it: fences, spans across lines, in quotes, lists and tables alike.
  test("code is what the author typed, read by the renderer that draws it", () => {
    const fenced = ["Run `[x](docs/x.md)`:", "```md", "![shot](docs/shot.png)", "```", "[y](y.md)"]
    expect(at(fenced.join("\n"))).toEqual([
      ["code", "[x](docs/x.md)"],
      ["code", "![shot](docs/shot.png)"],
      ["link", `${G}/blob/main/y.md`],
    ])
    expect(at("See [`make`](docs/make.md).")).toEqual([
      ["link", `${G}/blob/main/docs/make.md`],
      ["code", "make"],
    ])
    expect(at("> Run `a\n> [docs](docs/a.md)` now")).toEqual([["code", "a\n[docs](docs/a.md)"]])
    expect(
      at("> [!NOTE]\n> ```sh\n> make\n> ```\n> Use `a`, see [docs](docs/a.md) and `b`."),
    ).toEqual([
      ["code", "make"],
      ["code", "a"],
      ["link", `${G}/blob/main/docs/a.md`],
      ["code", "b"],
    ])
    expect(at("> | a | b |\n> | - | - |\n> | `x | y |\n> | [d](d.md) | `z |")).toEqual([
      ["link", `${G}/blob/main/d.md`],
    ])
    expect(at("1. step\n   > note `a\n> [x](x.md) `")).toEqual([["link", `${G}/blob/main/x.md`]])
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

describe("commitChecks", () => {
  const run = (id, workflowId, sha, status, conclusion, name = `W${workflowId}`) => ({
    id,
    workflowId,
    sha,
    status,
    conclusion,
    name,
  })
  test("each workflow's latest run at the commit, said as the worst of them", () => {
    const runs = [
      run(9, 1, "a", "in_progress", undefined, "CI"),
      run(8, 2, "a", "completed", "failure", "Deploy"),
      run(7, 1, "a", "completed", "success", "CI"),
      run(6, 3, "b", "completed", "failure"),
    ]
    expect(commitChecks(runs, "a")).toEqual({
      word: "failed",
      tone: "danger",
      run: runs[1],
      runs: [runs[0], runs[1]],
      says: "CI running · Deploy failed",
    })
    expect(commitChecks(runs, "c")).toBeUndefined()
  })
  test("running outweighs a success, and a skipped run says nothing beside one", () => {
    expect(
      commitChecks([run(2, 1, "a", "completed", "success"), run(1, 2, "a", "queued")], "a")?.word,
    ).toBe("queued")
    expect(
      commitChecks(
        [run(2, 1, "a", "completed", "skipped"), run(1, 2, "a", "completed", "success")],
        "a",
      )?.word,
    ).toBe("succeeded")
    expect(commitChecks([run(1, 1, "a", "completed", "cancelled")], "a")?.word).toBe("cancelled")
  })
})

describe("overviewCheckout", () => {
  const checkout = (path, worktree) => ({ path, worktree })
  test("a checkout before its worktrees, the rest counted", () => {
    const all = [checkout("/srv/w1", true), checkout("/srv/a"), checkout("/srv/w2", true)]
    expect(overviewCheckout(all)).toEqual({ shown: all[1], others: 2 })
  })
  test("worktrees alone, one, and none", () => {
    expect(overviewCheckout([checkout("/srv/w1", true)])).toEqual({
      shown: checkout("/srv/w1", true),
      others: 0,
    })
    expect(overviewCheckout([])).toEqual({ shown: undefined, others: 0 })
  })
})
