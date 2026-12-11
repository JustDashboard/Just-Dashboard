import { describe, expect, test } from "bun:test"
import { absoluteReadme, commitChecks, languageShares, overviewCheckout } from "./readme-model"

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
  test("links side by side are each made whole", () => {
    expect(at("[a](a.md)[b](b.md), ![c](c.png)![d](d.png)")).toBe(
      "[a](https://github.com/northwind/api/blob/main/a.md)" +
        "[b](https://github.com/northwind/api/blob/main/b.md), " +
        "![c](https://github.com/northwind/api/raw/main/c.png)" +
        "![d](https://github.com/northwind/api/raw/main/d.png)",
    )
  })
  test("a badge's picture is a raw file and its link a page, never the other way", () => {
    expect(at("[![CI](docs/ci.svg)](docs/ci.md)")).toBe(
      "[![CI](https://github.com/northwind/api/raw/main/docs/ci.svg)]" +
        "(https://github.com/northwind/api/blob/main/docs/ci.md)",
    )
  })
  test("the HTML a README is laid out in is made whole too", () => {
    expect(at('<p align="center"><img width="200" src="docs/logo.png" alt="Logo"></p>')).toBe(
      '<p align="center"><img width="200" src="https://github.com/northwind/api/raw/main/docs/logo.png" alt="Logo"></p>',
    )
    expect(at("<a href='CONTRIBUTING.md'>Contributing</a> <video src=\"demo.mp4\"></video>")).toBe(
      "<a href='https://github.com/northwind/api/blob/main/CONTRIBUTING.md'>Contributing</a> " +
        '<video src="https://github.com/northwind/api/raw/main/demo.mp4"></video>',
    )
    // An absolute address, a data- attribute and srcset are left as written.
    const kept =
      '<img src="https://example.net/a.png"><img data-src="a.png"><img srcset="a.png 2x">'
    expect(at(kept)).toBe(kept)
  })
  test("code is what the author typed: fences and backticked spans are left alone", () => {
    const source = [
      "Run `[x](docs/x.md)` like this:",
      "```md",
      "![shot](docs/shot.png)",
      "```",
      "~~~",
      '<img src="a.png">',
      "~~~",
      "Then [read](docs/x.md).",
    ].join("\n")
    expect(at(source)).toBe(
      source.replace(
        "[read](docs/x.md)",
        "[read](https://github.com/northwind/api/blob/main/docs/x.md)",
      ),
    )
  })
  test("a link whose words are code is still a link, and a link inside a span stays words", () => {
    expect(at("See [`CONTRIBUTING.md`](CONTRIBUTING.md) and ![`shot`](shot.png).")).toBe(
      "See [`CONTRIBUTING.md`](https://github.com/northwind/api/blob/main/CONTRIBUTING.md) " +
        "and ![`shot`](https://github.com/northwind/api/raw/main/shot.png).",
    )
    // A span opened by two backticks holds one, and its link is the words typed; an
    // unclosed backtick is a word, and what follows it is read.
    expect(at("``a `[x](x.md)` b`` then [y](y.md), and ` alone [z](z.md)")).toBe(
      "``a `[x](x.md)` b`` then [y](https://github.com/northwind/api/blob/main/y.md), " +
        "and ` alone [z](https://github.com/northwind/api/blob/main/z.md)",
    )
    // A span ends with its paragraph.
    expect(at("`a\n\nb` [x](x.md)")).toBe(
      "`a\n\nb` [x](https://github.com/northwind/api/blob/main/x.md)",
    )
    // An escaped bracket or backtick is a character, not the start of anything.
    expect(at("\\[x](x.md) \\`[y](y.md)\\`")).toBe(
      "\\[x](x.md) \\`[y](https://github.com/northwind/api/blob/main/y.md)\\`",
    )
  })
  test("a stray backtick reaches no further than the words the renderer reads as one", () => {
    const made = "[docs](https://github.com/northwind/api/blob/main/docs/a.md)"
    // Each `\`` below is never closed where the renderer reads it, and the link after it is
    // in a paragraph, an item, a cell of its own: a span reaching the later backtick took it.
    for (const source of [
      "Use the ` key.\r\n\r\nSee [docs](docs/a.md) and `x`.\r\n",
      "Use the ` key.\n  \t\nSee [docs](docs/a.md) and `x`.",
      "# Install `foo\nSee [docs](docs/a.md) and `x`.",
      "- use `x\n- see [docs](docs/a.md) `y`",
      "1. Clone:\n\n    ```sh\n    git clone x\n\n    make\n    ```\n2. See [docs](docs/a.md) and `make`.",
      "> a `b\n\nSee [docs](docs/a.md) `c`",
      "| a | b |\n| - | - |\n| `x | [docs](docs/a.md) `y` |",
      "```\nx\n```\n| a | b |\n| - | - |\n| `x | [docs](docs/a.md) `y` |",
    ]) {
      expect(at(source)).toContain(made)
    }
    // A span the renderer reads across a line, in a paragraph or an item, is still one.
    expect(at("Run `npm\ninstall` then see [docs](docs/a.md) and `x`.")).toContain(made)
    expect(at("- a `b\n  c` [docs](docs/a.md) `y`")).toContain(made)
    expect(at("Run `a\n[docs](docs/a.md)` now")).toBe("Run `a\n[docs](docs/a.md)` now")
    // In a quote the words go on only under as many marks: a quote's line after another is
    // the same paragraph, a line under fewer marks or none, an empty mark or a block is not.
    for (const source of [
      "> Run `a\n> [docs](docs/a.md)` now",
      "> > Run `a\n> > [docs](docs/a.md)` now",
      ">Run `a\r\n>  [docs](docs/a.md)` now",
      "> - a `b\n>   [docs](docs/a.md)` now",
    ]) {
      expect(at(source)).toBe(source)
    }
    for (const source of [
      "> a `b\nSee [docs](docs/a.md) `c`",
      "> > a `b\n> See [docs](docs/a.md) `c`",
      "> a `b\n>\n> See [docs](docs/a.md) `c`",
      "> a `b\n> \r\n> See [docs](docs/a.md) `c`",
      "> a `b\n> - see [docs](docs/a.md) `c`",
      "> a `b\n> > see [docs](docs/a.md) `c`",
      "> # Install `foo\n> See [docs](docs/a.md) and `x`.",
    ]) {
      expect(at(source)).toContain(made)
    }
    // A `|` in a paragraph, and a rule under one that a paragraph holds, are no table.
    expect(at("Use `a | b` and [docs](docs/a.md).")).toContain(made)
    expect(at("text a | b\n---\nrun `[docs](docs/a.md)`")).toBe(
      "text a | b\n---\nrun `[docs](docs/a.md)`",
    )
  })
  test("a badge's picture is made whole where its link is an address already", () => {
    expect(at("[![CI](ci.svg)](https://ci.example.net/northwind)")).toBe(
      "[![CI](https://github.com/northwind/api/raw/main/ci.svg)](https://ci.example.net/northwind)",
    )
    expect(at('[<img src="logo.png">](docs/a.md)')).toBe(
      '[<img src="https://github.com/northwind/api/raw/main/logo.png">]' +
        "(https://github.com/northwind/api/blob/main/docs/a.md)",
    )
  })
  test("a name written escaped is escaped once, and an escaped climb is still a climb", () => {
    expect(at("[notes](docs/My%20Notes.md) [odd](%zz.md)")).toBe(
      "[notes](https://github.com/northwind/api/blob/main/docs/My%20Notes.md) " +
        "[odd](https://github.com/northwind/api/blob/main/%25zz.md)",
    )
    expect(at("[up](%2E%2E/x.md)")).toBe("[up](%2E%2E/x.md)")
  })
  test("an address may hold one pair of parentheses, as the renderer reads it", () => {
    expect(at("[spec](docs/rfc(draft).md)")).toBe(
      "[spec](https://github.com/northwind/api/blob/main/docs/rfc(draft).md)",
    )
  })
  // A hundred thousand open brackets took the old patterns minutes; read in one pass, a
  // fraction of a second, with room for a loaded machine. Backticks too: a span is looked
  // for once per run, never once per backtick.
  test("a hundred thousand brackets are read in one pass", () => {
    let falling = ""
    for (let ticks = 60; ticks > 0; ticks--) falling += "`".repeat(ticks) + "a"
    const started = performance.now()
    for (const filler of [
      "[",
      "![",
      "[a",
      "<img ",
      "[![a](b)",
      "[a](" + "b".repeat(3000),
      "[`",
      "`[",
      "![`",
      "[a`](",
      falling,
      // Lines a span is looked across, each tried as a block's start.
      "`a\n",
      "`\r\n \r\n",
      "# `a\nb ",
      "| `a | b |\n",
      "`a\n_ _ _ _ _ _ _ _ x\n",
      // Quote marks a span is looked under, line after line.
      "> `a\n",
      "> > > `a\n> > ",
      "> ".repeat(300) + falling + "\n",
      falling + "\n" + "- ".repeat(50) + "x\n",
    ]) {
      at(filler.repeat(Math.ceil(100_000 / filler.length)))
    }
    expect(performance.now() - started).toBeLessThan(2000)
  })
  // The line under a row is tried as a table's rule; a hundred thousand spaces on it took
  // the renderer's pattern, with two runs of spaces side by side, seconds per split.
  test("a long line of spaces under a row is read in one pass", () => {
    const started = performance.now()
    for (const under of [" ", "|-", "| :--", "|---|"]) {
      at(`a | [b](docs/b.md)\n${under}${" ".repeat(100_000)}x\n[c](docs/c.md)`)
    }
    expect(performance.now() - started).toBeLessThan(2000)
    // And a rule is still a rule, a table's cells still read one at a time.
    expect(at("a | `b\n --- | :-: \n[c](c.md) | `d")).toBe(
      "a | `b\n --- | :-: \n[c](https://github.com/northwind/api/blob/main/c.md) | `d",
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
