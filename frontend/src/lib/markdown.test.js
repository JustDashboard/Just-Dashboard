import { describe, expect, test } from "bun:test"
import {
  isForgeMedia,
  markdownMedia,
  onlyMedia,
  parseInline,
  parseMarkdown,
  relativeRef,
  safeHref,
} from "./markdown"

describe("reading a pull request's description", () => {
  test("headings, paragraphs and soft breaks", () => {
    const blocks = parseMarkdown("## What changed\n\nRemove the import\npage entirely.")
    expect(blocks[0]).toEqual({ t: "heading", level: 2, c: [{ t: "text", v: "What changed" }] })
    expect(blocks[1]).toEqual({
      t: "paragraph",
      c: [{ t: "text", v: "Remove the import" }, { t: "br" }, { t: "text", v: "page entirely." }],
    })
  })

  test("lists, task lists and a nested list stay one list", () => {
    const [list] = parseMarkdown("- [x] done\n- [ ] open\n  - nested\n\n- after a gap")
    expect(list.t).toBe("list")
    expect(list.items).toHaveLength(3)
    expect(list.items[0]).toMatchObject({ task: true, done: true })
    expect(list.items[1]).toMatchObject({ task: true, done: false })
    expect(list.items[1].c[1].t).toBe("list")
    const [ordered] = parseMarkdown("3. three\n4. four")
    expect(ordered).toMatchObject({ t: "list", ordered: true, start: 3 })
  })

  test("fenced code keeps its text exactly, and its language", () => {
    const [code] = parseMarkdown("```go\nfunc main() {\n  **not bold**\n}\n```")
    expect(code).toEqual({ t: "code", lang: "go", v: "func main() {\n  **not bold**\n}" })
  })

  test("quotes, rules and tables", () => {
    const blocks = parseMarkdown("> quoted\n\n---\n\n| a | b |\n|:--|--:|\n| 1 | 2 |")
    expect(blocks.map((b) => b.t)).toEqual(["quote", "rule", "table"])
    expect(blocks[2].align).toEqual(["left", "right"])
    expect(blocks[2].rows[0][1]).toEqual([{ t: "text", v: "2" }])
  })

  test("HTML in the source does not become markup", () => {
    const blocks = parseMarkdown("<!-- fill this in -->\nHello<br>world <script>x</script>")
    expect(JSON.stringify(blocks)).toContain("<script>x</script>")
  })
})

describe("inline runs", () => {
  test("emphasis, code and strike", () => {
    expect(parseInline("**bold** and *it* and `co*de` and ~~gone~~")).toEqual([
      { t: "strong", c: [{ t: "text", v: "bold" }] },
      { t: "text", v: " and " },
      { t: "em", c: [{ t: "text", v: "it" }] },
      { t: "text", v: " and " },
      { t: "code", v: "co*de" },
      { t: "text", v: " and " },
      { t: "del", c: [{ t: "text", v: "gone" }] },
    ])
  })

  test("snake_case is not emphasis", () => {
    expect(parseInline("adoption_enc and value_mode")).toEqual([
      { t: "text", v: "adoption_enc and value_mode" },
    ])
  })

  test("references, mentions and links", () => {
    expect(parseInline("Reverts #145 for @Wayy01, see https://example.com/x.")).toEqual([
      { t: "text", v: "Reverts " },
      { t: "ref", n: 145 },
      { t: "text", v: " for " },
      { t: "mention", v: "Wayy01" },
      { t: "text", v: ", see " },
      { t: "link", href: "https://example.com/x", c: [{ t: "text", v: "https://example.com/x" }] },
      { t: "text", v: "." },
    ])
  })

  test("a link that would run something is its text", () => {
    expect(parseInline("[click](javascript:alert(1))")).toEqual([{ t: "text", v: "click" }])
    expect(safeHref("JAVASCRIPT:alert(1)")).toBeUndefined()
    expect(safeHref("https://github.com")).toBe("https://github.com")
  })

  test("an image is data, and one that would run something is its text", () => {
    expect(parseInline("![shot](https://x.test/a.png)")).toEqual([
      { t: "image", src: "https://x.test/a.png", alt: "shot" },
    ])
    expect(parseInline("![shot](javascript:alert(1))")).toEqual([{ t: "text", v: "shot" }])
  })

  test("a badge is its picture rather than brackets around one", () => {
    expect(parseInline("[![ci](https://x.test/b.svg)](https://x.test/run)")).toEqual([
      { t: "image", src: "https://x.test/b.svg", alt: "ci" },
    ])
  })

  test("an upload alone on its line is the file, and in a sentence a link", () => {
    const url = "https://github.com/user-attachments/assets/1a2b-3c"
    expect(parseInline(url)).toEqual([{ t: "image", src: url, alt: "" }])
    expect(parseInline(`see ${url} there`)[1]).toEqual({
      t: "link",
      href: url,
      c: [{ t: "text", v: url }],
    })
  })
})

describe("the HTML a description is written in", () => {
  test("a fold keeps its summary and reads what is in it", () => {
    const blocks = parseMarkdown(
      "<details><summary><code>/docker</code></summary>\n\n**Before**\n\n![](https://x.test/a.png)\n\n</details>\n\nAfter it",
    )
    expect(blocks[0].t).toBe("details")
    expect(blocks[0].open).toBe(false)
    expect(parseMarkdown("<details open>\nx\n</details>")[0].open).toBe(true)
    expect(blocks[0].summary).toEqual([{ t: "code", v: "/docker" }])
    expect(blocks[0].c.map((b) => b.t)).toEqual(["paragraph", "paragraph"])
    expect(blocks[1]).toEqual({ t: "paragraph", c: [{ t: "text", v: "After it" }] })
  })

  test("a fold inside a fold closes where it should", () => {
    const blocks = parseMarkdown(
      "<details><summary>a</summary>\n<details><summary>b</summary>\nin\n</details>\nout\n</details>",
    )
    expect(blocks).toHaveLength(1)
    expect(blocks[0].c.map((b) => b.t)).toEqual(["details", "paragraph"])
  })

  test("a tag with no opening one is not printed", () => {
    expect(parseMarkdown("text\n</details>")).toEqual([
      { t: "paragraph", c: [{ t: "text", v: "text" }] },
    ])
  })

  test("img and video are the media they name", () => {
    const [p] = parseMarkdown(
      '<img src="https://x.test/a.png" alt="shot" width="300"> <video src="https://x.test/b.mp4" controls></video>',
    )
    expect(p.c.filter((r) => r.t === "image")).toEqual([
      { t: "image", src: "https://x.test/a.png", alt: "shot" },
      { t: "image", src: "https://x.test/b.mp4", alt: "" },
    ])
  })

  test("an attribute is read where it starts, quoted or not", () => {
    const images = (source) =>
      (parseMarkdown(source)[0]?.c ?? []).filter((run) => run.t === "image").map((run) => run.src)
    // `data-src` is not `src`, and an alt holding the words ` src=` is the alt's.
    expect(images('<img data-src="https://x.test/a.png">')).toEqual([])
    expect(images(`<img alt="see src='https://x.test/b.png'" src="https://x.test/c.png">`)).toEqual(
      ["https://x.test/c.png"],
    )
    expect(images("<img src=https://x.test/d.png width=10>")).toEqual(["https://x.test/d.png"])
    expect(images('<img/src="https://x.test/e.png"/>')).toEqual(["https://x.test/e.png"])
    // An unquoted value runs to a space, `=` and all; a quoted one needs no space after it.
    expect(images("<img src=https://x.test/g.png?w=1&h=2>")).toEqual([
      "https://x.test/g.png?w=1&h=2",
    ])
    expect(parseMarkdown('<img alt="x"src="https://x.test/h.png">')[0].c).toEqual([
      { t: "image", src: "https://x.test/h.png", alt: "x" },
    ])
    expect(parseMarkdown('<img src="https://x.test/i.png"alt="Logo">')[0].c).toEqual([
      { t: "image", src: "https://x.test/i.png", alt: "Logo" },
    ])
    expect(parseMarkdown("<a href=https://x.test/a?b=c>x</a>")[0].c).toEqual([
      { t: "link", href: "https://x.test/a?b=c", c: [{ t: "text", v: "x" }] },
    ])
    // A quote after `=` opens a quoted value, held whole, `>` and all; a tag whose quote is
    // left open never closes, and stays its words.
    expect(images('<img src="https://x.test/j.png>')).toEqual([])
    expect(parseMarkdown('<img src="https://x.test/k.png" alt="a>')[0].c).toEqual([
      { t: "text", v: '<img src="https://x.test/k.png" alt="a>' },
    ])
    expect(parseMarkdown('<img alt="a > b" src="https://x.test/n.png">')[0].c).toEqual([
      { t: "image", src: "https://x.test/n.png", alt: "a > b" },
    ])
    expect(parseMarkdown('<code title="a>b">x</code>')[0].c).toEqual([{ t: "code", v: "x" }])
    // A tag never crosses a blank line, so words that only look like one keep what follows.
    expect(parseMarkdown("use <br or two spaces.\n\n## Install\n\nthen >").map((b) => b.t)).toEqual(
      ["paragraph", "heading", "paragraph"],
    )
    expect(images('<img\n  src="https://x.test/o.png"\n  width="200">')).toEqual([
      "https://x.test/o.png",
    ])
    // A long alt or address wraps inside its quotes, never across a blank line, and a
    // browser drops the line end from an address; a break is never written across a line.
    expect(
      parseMarkdown('<img src="https://x.test/p.png" alt="A long\ndescription">')[0].c,
    ).toEqual([{ t: "image", src: "https://x.test/p.png", alt: "A long description" }])
    expect(images('<img src="https://x.test/q.png" alt="a\n\nb">')).toEqual([])
    // A value may start on the line after `=`; a quote's marks and a list's indent on a
    // wrapped line are the block's, not the value's.
    expect(parseMarkdown('<img src="https://x.test/r.png" alt=\n  "one \t\n  two">')[0].c).toEqual([
      { t: "image", src: "https://x.test/r.png", alt: "one two" },
    ])
    expect(parseMarkdown('> <img src="https://x.test/s.png" alt="one\n> two">')[0].c[0].c).toEqual([
      { t: "image", src: "https://x.test/s.png", alt: "one two" },
    ])
    expect(
      parseMarkdown('- <a href="https://x.test/long\n  /path">l</a>')[0].items[0].c[0].c,
    ).toEqual([{ t: "link", href: "https://x.test/long/path", c: [{ t: "text", v: "l" }] }])
    expect(images('<img src="https://x.test/badge/a-b-\ngreen" alt="x">')).toEqual([
      "https://x.test/badge/a-b-green",
    ])
    expect(parseMarkdown('<a href="https://x.test/very/long\n/url">label</a>')[0].c).toEqual([
      { t: "link", href: "https://x.test/very/long/url", c: [{ t: "text", v: "label" }] },
    ])
    // An apostrophe in words never pairs with one lines below to make a tag.
    expect(
      parseMarkdown("Use the <details element if it's long.\nHere's the thing\n> Note").map(
        (b) => b.t,
      ),
    ).toEqual(["paragraph", "quote"])
    expect(
      JSON.stringify(parseMarkdown("The <p in the docs isn't right.\nIt's -> here.")),
    ).toContain("It's -")
    expect(parseMarkdown("use <br or two spaces.\n## Install\n> quote").map((b) => b.t)).toEqual([
      "paragraph",
      "heading",
      "quote",
    ])
    // A name runs to a space, `/` or `>`: these are other elements, left as their words.
    expect(images('<img-card src="https://x.test/l.png">')).toEqual([])
    expect(JSON.stringify(parseMarkdown('<a-b href="https://x.test/m">y</a>'))).not.toContain(
      '"t":"link"',
    )
    expect(parseMarkdown("<details-x>\nin\n</details>")[0].t).toBe("paragraph")
    // A fold opens on its own `open`, bare or with a value, not on the word in another one.
    expect(parseMarkdown('<details open="">\nx\n</details>')[0].open).toBe(true)
    expect(parseMarkdown('<details data-open title="open">\nx\n</details>')[0].open).toBe(false)
    // A break and a code span with attributes are what they mean; `<p-x>` goes, as on GitHub.
    expect(parseMarkdown('a<br clear="all">b <code class="x">c</code><p-x>')[0].c).toEqual([
      { t: "text", v: "a" },
      { t: "br" },
      { t: "text", v: "b " },
      { t: "code", v: "c" },
    ])
    expect(parseMarkdown('<a aria-href="https://x.test/no" HREF="https://x.test/f">f</a>')).toEqual(
      [
        {
          t: "paragraph",
          c: [{ t: "link", href: "https://x.test/f", c: [{ t: "text", v: "f" }] }],
        },
      ],
    )
  })

  test("a comment goes, one never closed stays, and runs of tags or spaces are read once", () => {
    const words = (source) => JSON.stringify(parseMarkdown(source))
    expect(parseMarkdown("a<!-- b -->c<!--\nd\n-->e")[0].c).toEqual([{ t: "text", v: "ace" }])
    expect(words("a <!-- b")).toContain("a <!-- b")
    expect(words("<!---->x<!-- -- -->y")).toContain('"xy"')
    const started = performance.now()
    parseMarkdown("<!--".repeat(50_000))
    parseMarkdown("<details x <br <img <a ".repeat(10_000))
    parseMarkdown("a" + " ".repeat(200_000) + "x")
    // `=` at a line's end then a quoted value is read one way only.
    parseMarkdown("<img " + '=\n"x"\n'.repeat(10_000))
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test("what is inside code stays the words the author typed", () => {
    expect(parseMarkdown('```html\n<img src="https://x.test/a.png">\n```')).toEqual([
      { t: "code", lang: "html", v: '<img src="https://x.test/a.png">' },
    ])
    expect(parseInline("`<b>x</b>`")).toEqual([{ t: "code", v: "<b>x</b>" }])
    expect(parseMarkdown("`<details>` is a tag")[0].c[0]).toEqual({ t: "code", v: "<details>" })
  })
})

describe("media", () => {
  test("only GitHub's media hosts are drawn", () => {
    expect(isForgeMedia("https://raw.githubusercontent.com/o/r/abc/a.png")).toBe(true)
    expect(isForgeMedia("https://github.com/user-attachments/assets/abc")).toBe(true)
    expect(isForgeMedia("https://github.com/settings/profile")).toBe(false)
    expect(isForgeMedia("http://raw.githubusercontent.com/a.png")).toBe(false)
    expect(isForgeMedia("https://githubusercontent.com.evil.test/a.png")).toBe(false)
    expect(isForgeMedia("https://x.test/a.png")).toBe(false)
    expect(isForgeMedia("not a url")).toBe(false)
  })

  test("the lightbox steps through a body's pictures once each, folds and tables included", () => {
    const a = "https://raw.githubusercontent.com/o/r/s/a.png"
    const b = "https://raw.githubusercontent.com/o/r/s/b.png"
    const blocks = parseMarkdown(
      `![one](${a})\n\n|x|\n|-|\n|![two](${b})|\n\n<details><summary>s</summary>\n\n![again](${a})\n![far](https://x.test/c.png)\n</details>`,
    )
    expect(markdownMedia(blocks).map((m) => m.src)).toEqual([a, b])
  })

  test("a paragraph of pictures is told from a sentence with one in it", () => {
    expect(onlyMedia(parseInline("![a](https://x.test/a.png)\n![b](https://x.test/b.png)"))).toBe(
      true,
    )
    expect(onlyMedia(parseInline("see ![a](https://x.test/a.png)"))).toBe(false)
  })
})

describe("a reference made whole as it is read", () => {
  const resolve = (ref, kind) =>
    ref === "skip.md" ? undefined : ref === "bad" ? "javascript:x" : `https://x.test/${kind}/${ref}`
  test("only what is drawn as a link or a picture is asked about, by what it is", () => {
    const [paragraph] = parseMarkdown(
      "[a](a.md) ![b](b.png) [![c](c.svg)](c.md) `[d](d.md)` [e](skip.md) [f](bad) [g](#top)",
      { resolve },
    )
    expect(paragraph.c.filter((run) => run.t !== "text")).toEqual([
      { t: "link", href: "https://x.test/link/a.md", c: [{ t: "text", v: "a" }] },
      { t: "image", src: "https://x.test/image/b.png", alt: "b" },
      { t: "image", src: "https://x.test/image/c.svg", alt: "c" },
      { t: "code", v: "[d](d.md)" },
    ])
  })
  test("the HTML's pictures and links too, and the next parse without it is a description again", () => {
    const [paragraph] = parseMarkdown('<img src="logo.png"> <a href="docs/a.md">docs</a>', {
      resolve,
    })
    expect(paragraph.c.filter((run) => run.t !== "text")).toEqual([
      { t: "image", src: "https://x.test/image/logo.png", alt: "" },
      { t: "link", href: "https://x.test/link/docs/a.md", c: [{ t: "text", v: "docs" }] },
    ])
    expect(parseMarkdown("[a](a.md)")[0].c).toEqual([{ t: "text", v: "a" }])
  })
  test("an unquoted picture too, Windows line ends, and over Files' own keeping", () => {
    const [paragraph] = parseMarkdown("<img src=logo.png?v=2>\r\n[a](a.md)", {
      resolve,
      relative: true,
    })
    expect(paragraph.c.filter((run) => run.t !== "text" && run.t !== "br")).toEqual([
      { t: "image", src: "https://x.test/image/logo.png?v=2", alt: "" },
      { t: "link", href: "https://x.test/link/a.md", c: [{ t: "text", v: "a" }] },
    ])
  })
  test("a quote left open is no address, whatever the resolver would make of it", () => {
    for (const source of ['<img src="logo.png>', '<a href="docs/a.md>x</a>']) {
      const runs = parseMarkdown(source, { resolve })[0]?.c ?? []
      expect(runs.filter((run) => run.t === "image" || run.t === "link")).toEqual([])
    }
  })
  test("a resolver that reads Markdown itself leaves the parse it runs in as it was", () => {
    const reading = (ref, kind) => {
      parseMarkdown(`[inner](${ref})`)
      return resolve(ref, kind)
    }
    const [paragraph] = parseMarkdown("[a](a.md) [b](b.md)", { resolve: reading })
    expect(paragraph.c.filter((run) => run.t === "link").map((run) => run.href)).toEqual([
      "https://x.test/link/a.md",
      "https://x.test/link/b.md",
    ])
  })
})

describe("a file on this server, read in Files", () => {
  test("a reference with no scheme is kept only when asked for", () => {
    const source = "[setup](docs/setup.md) and ![shot](./shot.png)"
    expect(parseMarkdown(source)[0].c[0]).toEqual({ t: "text", v: "setup" })
    const [paragraph] = parseMarkdown(source, { relative: true })
    expect(paragraph.c[0]).toMatchObject({ t: "link", href: "docs/setup.md" })
    expect(paragraph.c[2]).toEqual({ t: "image", src: "./shot.png", alt: "shot" })
    // The next parse without the option is a description again.
    expect(parseMarkdown(source)[0].c[0]).toEqual({ t: "text", v: "setup" })
  })

  test("what runs or leaves is never a reference, asked for or not", () => {
    for (const href of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "//evil.test/x",
      "\\\\evil.test\\x",
      "#top",
    ]) {
      const [paragraph] = parseMarkdown(`[go](${href})`, { relative: true })
      expect(paragraph.c.every((run) => run.t === "text")).toBe(true)
    }
    expect(relativeRef("java\u0009script:x")).toBeUndefined()
    expect(relativeRef("a/b.md")).toBe("a/b.md")
  })

  test("raw HTML is words, never markup", () => {
    const blocks = parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">', {
      relative: true,
    })
    expect(JSON.stringify(blocks)).not.toContain('"t":"html"')
    expect(blocks[0]).toEqual({
      t: "paragraph",
      c: [{ t: "text", v: "<script>alert(1)</script>" }],
    })
  })
})
