import { describe, expect, test } from "bun:test"
import {
  afterSave,
  carried,
  edited,
  left,
  sameRows,
  since,
  standing,
  typed,
  unsaved,
} from "./edits"

const saved = { runs: "100", hours: "24" }

test("a field nobody touched follows what is read, and one that was typed in stays", () => {
  const edits = edited({}, saved, { runs: "200" })
  expect(edits).toEqual({ runs: { from: "100", to: "200" } })
  expect({ ...{ runs: "300", hours: "48" }, ...typed(edits) }).toEqual({ runs: "200", hours: "48" })
})

test("a field that was put back is no edit, whatever was saved meanwhile", () => {
  const edits = edited({}, saved, { runs: "1000" })
  // Somebody else changed it while it was typed in. It began from 100, and goes back to that.
  const now = { ...saved, runs: "300" }
  expect(edited(edits, now, { runs: "10" })).toEqual({ runs: { from: "100", to: "10" } })
  expect(edited(edits, now, { runs: "100" })).toEqual({})
  // And what is saved by now needs no saving either.
  expect(edited(edits, now, { runs: "300" })).toEqual({})
  expect(edited({}, saved, { runs: "100" })).toEqual({})
})

test("a field that says what it began from for one key goes on saying what is typed in it", () => {
  // From 4 to 42, somebody else saves 8, and on to 48: a backspace, and another key.
  let edits = edited({}, { retries: "4" }, { retries: "42" }, true)
  const now = { retries: "8" }
  const shows = () => ({ ...now, ...typed(standing(edits, now)) }).retries
  edits = edited(edits, now, { retries: shows().slice(0, -1) }, true)
  expect(shows()).toBe("4")
  // It is not to be saved as it stands, and once the field is left it says what is saved.
  expect(unsaved(edits, now)).toEqual({})
  expect(left(edits)).toEqual({})
  edits = edited(edits, now, { retries: `${shows()}8` }, true)
  expect(shows()).toBe("48")
  expect(unsaved(edits, now)).toEqual({ retries: { from: "4", to: "48" } })
})

test("what the server says by itself is no longer to be saved", () => {
  const edits = edited({}, { topics: ["a"], name: "api" }, { topics: ["a", "b"], name: "web" })
  expect(unsaved(edits, { topics: ["a"], name: "api" })).toBe(edits)
  expect(unsaved(edits, { topics: ["a", "b"], name: "api" })).toEqual({
    name: { from: "api", to: "web" },
  })
})

describe("what is typed while a save is on its way", () => {
  const sent = edited({}, saved, { runs: "200", hours: "48" })

  test("is still to be saved, as an edit of what was sent", () => {
    const later = edited(sent, saved, { hours: "72" })
    expect(since(later, sent, { runs: "200", hours: "72" })).toEqual({
      hours: { from: "48", to: "72" },
    })
    expect(since(sent, sent, { runs: "200", hours: "48" })).toEqual({})
  })

  test("is an edit too where it puts the field back to what it was before", () => {
    const later = edited(sent, saved, { hours: "24" })
    expect(since(later, sent, { runs: "200", hours: "24" })).toEqual({
      hours: { from: "48", to: "24" },
    })
  })

  test("stands over what was saved of a draft that is held whole", () => {
    const from = { command: "  bun start ", port: 3000, checks: ["a", "b"] }
    const now = { command: "bun start", port: 3000, checks: ["a", "b"] }
    // Nothing since: the draft says what is saved, in the shape it was saved in.
    expect(afterSave(from, from, now)).toBe(now)
    expect(afterSave({ ...from, port: 8080 }, from, now)).toEqual({ ...now, port: 8080 })
    // A field that was added since, and one that was taken out.
    expect(afterSave({ ...from, memory: 512 }, from, now)).toEqual({ ...now, memory: 512 })
    expect(afterSave({ command: from.command, port: 3000 }, from, now)).toEqual({
      command: "bun start",
      port: 3000,
    })
  })

  test("is told apart row by row in a list", () => {
    const from = [{ name: " a " }, { name: "b" }]
    const now = [{ name: "a" }, { name: "b" }]
    expect(afterSave([...from, { name: "c" }], from, now)).toEqual([...now, { name: "c" }])
    expect(afterSave([from[1]], from, now)).toEqual([{ name: "b" }])
    expect(afterSave([from[0], { name: "b2" }], from, now)).toEqual([{ name: "a" }, { name: "b2" }])
    // One the save dropped is gone, and one that was typed in since is not.
    expect(afterSave([from[0], { name: "b2" }], from, [{ name: "a" }])).toEqual([
      { name: "a" },
      { name: "b2" },
    ])
  })

  test("stays with its row where the server sorts the list", () => {
    const check = (name, required = true) => ({ name, type: "http", required, path: "/" })
    const sent = [check("web"), check("worker"), check("api")]
    const now = [check("api"), check("web"), check("worker")]
    // A switch turned off, a row renamed, and one taken out: each in the row it was done in.
    expect(afterSave([sent[0], check("worker", false), sent[2]], sent, now)).toEqual([
      check("api"),
      check("web"),
      check("worker", false),
    ])
    expect(afterSave([check("site"), sent[1], sent[2]], sent, now)).toEqual([
      check("api"),
      check("site"),
      check("worker"),
    ])
    expect(afterSave([sent[0], sent[2]], sent, now)).toEqual([check("api"), check("web")])
    // One put in since comes last, and one the server put in is there.
    expect(afterSave([...sent, check("new")], sent, now)).toEqual([...now, check("new")])
    expect(afterSave([sent[0], check("worker", false)], sent.slice(0, 2), now)).toEqual([
      check("api"),
      check("web"),
      check("worker", false),
    ])
    // Rows somebody has moved stay as they were moved.
    expect(afterSave([sent[1], sent[0], sent[2]], sent, now)).toEqual([
      check("worker"),
      check("web"),
      check("api"),
    ])
  })

  test("stays with its row where the server wrote the rows anew", () => {
    const row = (host, https = true) => ({ host, https })
    const sent = [row("Web.example "), row("API.example")]
    const now = [row("api.example"), row("web.example")]
    expect(afterSave([sent[0], row("API.example", false)], sent, now)).toEqual([
      row("api.example", false),
      row("web.example"),
    ])
    // Two that say the same are two.
    const twice = [row("a"), row("a")]
    expect(afterSave([row("a"), row("a", false)], twice, twice)).toEqual([
      row("a"),
      row("a", false),
    ])
  })
})

test("a row is found again after it was edited, and where the list was sorted", () => {
  const row = (name, on = true) => ({ name, on, path: "/" })
  const list = [row("web"), row("worker"), row("api")]
  expect(sameRows(list, [row("api"), row("web"), row("worker")])).toEqual([1, 2, 0])
  expect(sameRows(list, [row("web"), row("w", false), row("api")])).toEqual([0, 1, 2])
  expect(sameRows(list, [row("web"), { kind: "tcp" }, row("api")])).toEqual([0, 1, 2])
  expect(sameRows(list, [row("web"), row("api")])).toEqual([0, -1, 1])
  expect(sameRows(list, [...list, row("web")])).toEqual([0, 1, 2])
})

describe("a draft over what somebody else saved", () => {
  const check = (name, path = "/", required = true) => ({ name, kind: "http", path, required })
  const on = [check("web"), check("worker", "/up")]

  test("keeps what was typed, and the rest is new", () => {
    const was = { port: 3000, memory: 256, replay: { on: false, share: 5 } }
    const draft = { ...was, port: 8080, replay: { on: true, share: 5 } }
    const now = { port: 4000, memory: 512, replay: { on: false, share: 10 }, user: "app" }
    expect(carried(draft, was, now)).toEqual({
      port: 8080,
      memory: 512,
      replay: { on: true, share: 10 },
      user: "app",
    })
    expect(carried(draft, was, { ...was })).toBe(draft)
    expect(carried(was, was, now)).toEqual(now)
    // A group of fields somebody else took out is there as it was typed, and not a part of it.
    expect(carried(draft, was, { port: 3000, memory: 256 }).replay).toEqual(draft.replay)
    expect(carried(was, was, { port: 3000, memory: 256 })).toEqual({ port: 3000, memory: 256 })
  })

  test("takes an empty field for none where the form does", () => {
    const empty = (a, b) => (a || undefined) === (b || undefined)
    const equal = (a, b) => empty(a, b) || JSON.stringify(a) === JSON.stringify(b)
    const draft = { port: 3000, user: "" }
    expect(carried(draft, { port: 3000 }, { port: 3000, user: "app" }, [], equal)).toEqual({
      port: 3000,
      user: "app",
    })
  })

  test("is told apart row by row, by the name each has", () => {
    const draft = [check("web", "/health"), on[1], check("new")]
    expect(carried(draft, on, [check("api"), check("web", "/", false), on[1]])).toEqual([
      check("api"),
      check("web", "/health", false),
      on[1],
      check("new"),
    ])
    // Renamed here, and changed there.
    expect(carried([check("site"), on[1]], on, [check("web", "/", false), on[1]])).toEqual([
      check("site", "/", false),
      on[1],
    ])
    // Taken out here, and changed there.
    expect(carried([on[1]], on, [check("web", "/", false), on[1]])).toEqual([on[1]])
  })

  test("never ends up in another row", () => {
    // Somebody else put `api` where `web` was, and it says all that `web` did but the name.
    expect(carried([check("web", "/health"), on[1]], on, [check("api"), on[1]])).toEqual([
      check("api"),
      on[1],
      check("web", "/health"),
    ])
    expect(carried(on, on, [check("api"), on[1]])).toEqual([check("api"), on[1]])
  })

  test("nor in another port or another secret", () => {
    const port = (hostPort, containerPort) => ({ hostPort, containerPort, protocol: "tcp" })
    const local = (...one) => ({ ...port(...one), bindAddress: "127.0.0.1" })
    const was = [local(8080, 80)]
    expect(carried([local(8081, 80)], was, [local(9090, 90)])).toEqual([
      local(9090, 90),
      local(8081, 80),
    ])
    expect(carried([local(8081, 80)], was, [port(8080, 80)])).toEqual([port(8081, 80)])
    const secret = (variable, step = "install") => ({ variable, step })
    expect(carried([secret("A", "build")], [secret("A")], [secret("B")])).toEqual([
      secret("B"),
      secret("A", "build"),
    ])
  })

  test("is a row of its own beside one of the same name that somebody else put in", () => {
    // Each new check is called so at first, and the server takes two of a name.
    const mine = check("Readiness check", "/mine")
    const theirs = check("Readiness check", "/theirs")
    expect(carried([...on, mine], on, [...on, theirs])).toEqual([...on, theirs, mine])
    // Where it says nothing else it is that one, with what the server put to it.
    const stored = { ...check("readiness check", "/mine"), id: 4 }
    expect(carried([...on, mine], on, [...on, stored])).toEqual([...on, stored])
  })

  test("is one with a row of its address, of which there can be only one", () => {
    const site = (more) => ({ hostname: "shop.example.com", https: true, ...more })
    const mine = site({ protection: { username: "ann" } })
    const theirs = site({ protection: { username: "bob", hash: "$2y$" }, tunnel: true })
    expect(carried([mine], [], [theirs])).toEqual([{ ...theirs, protection: mine.protection }])
    expect(carried([site()], [], [theirs])).toEqual([theirs])
    // What is off was put in as well, also where the form takes that for nothing.
    const equal = (a, b) => (a || undefined) === (b || undefined)
    const off = site({ https: false })
    expect(carried([off], [], [theirs], [], equal)).toEqual([{ ...theirs, https: false }])
    // Taken out by somebody else and put in again, while it was being edited here.
    const was = [site()]
    expect(carried(carried([mine], was, []), [], [theirs])).toEqual([
      { ...theirs, protection: mine.protection },
    ])
    // Nothing was put in where a field is empty, or was only taken out.
    const open = site({ protection: undefined, tunnel: undefined, https: false })
    expect(carried([open], [], [theirs])).toEqual([{ ...theirs, https: false }])
    const mount = (source, target = "/data") => ({ source, target })
    expect(carried([mount("a")], [], [mount("b")])).toEqual([mount("a")])
    expect(carried([mount("")], [], [mount("b")])).toEqual([mount("b")])
    // Only a host is the same in small letters.
    const both = [mount("b"), mount("a", "/Data")]
    expect(carried([both[1]], [], [both[0]])).toEqual(both)
    const secret = (variable) => ({ variable, step: "build" })
    const secrets = [secret("HTTP_PROXY"), secret("http_proxy")]
    expect(carried([secrets[1]], [], [secrets[0]])).toEqual(secrets)
    const job = (more) => ({ kind: "backup", resourceKind: "job", resourceId: "3", ...more })
    expect(carried([job()], [], [job({ config: { maxAge: 24 } })])).toEqual([
      job({ config: { maxAge: 24 } }),
    ])
    const volume = { kind: "storage", resourceKind: "volume", resourceId: "3" }
    expect(carried([job()], [], [volume])).toEqual([volume, job()])
    // Two ports outside may lead to the same one inside.
    const port = (hostPort) => ({ hostPort, containerPort: 80 })
    expect(carried([port(8080)], [], [port(9090)])).toEqual([port(9090), port(8080)])
  })

  test("is done to a list that is a field too", () => {
    const rule = (name, action = "deny") => ({ name, action })
    const was = { rules: [rule("a"), rule("b")], allow: ["10.0.0.1"] }
    const draft = { rules: [rule("a"), rule("b", "allow")], allow: ["10.0.0.1"] }
    const now = { rules: [rule("b"), rule("c")], allow: ["10.0.0.2"] }
    expect(carried(draft, was, now)).toEqual({
      rules: [rule("b", "allow"), rule("c")],
      allow: ["10.0.0.2"],
    })
    // One that is left out where it is empty.
    expect(carried({ rules: [rule("a")] }, {}, { rules: [rule("b")] })).toEqual({
      rules: [rule("b"), rule("a")],
    })
  })

  test("is done to a list of addresses one by one, and to a command as a whole", () => {
    const was = { allow: ["10.0.0.1", "10.0.0.2"], pages: [502], command: ["sh", "-c", "up"] }
    const draft = { ...was, allow: ["10.0.0.1", "10.0.0.2", "10.0.0.3"], pages: [] }
    const now = { allow: ["10.0.0.2", "10.0.0.4"], pages: [404, 502], command: ["up"] }
    expect(carried(draft, was, now)).toEqual({
      allow: ["10.0.0.2", "10.0.0.4", "10.0.0.3"],
      pages: [404],
      command: ["up"],
    })
    // A name is another one in small letters, be it put in, taken out or corrected.
    const names = (...env) => ({ env })
    const proxies = ["HTTP_PROXY", "http_proxy"]
    expect(
      carried(names(...proxies), names("HTTP_PROXY"), names("DB_URL", "HTTP_PROXY")).env,
    ).toEqual(["DB_URL", ...proxies])
    expect(
      carried(names("HTTP_PROXY"), names(...proxies), names("DB_URL", ...proxies)).env,
    ).toEqual(["DB_URL", "HTTP_PROXY"])
    expect(carried(names("tag:Prod"), names("tag:prod"), names("ann", "tag:prod")).env).toEqual([
      "ann",
      "tag:Prod",
    ])
    const typed = { command: ["sh", "-c", "up --fast"] }
    expect(carried(typed, { command: ["sh", "-c", "up"] }, { command: ["bash"] })).toEqual(typed)
  })
})

describe("a save nobody heard of", () => {
  const check = (name, path = "/") => ({ name, kind: "http", path })
  const on = [check("web"), check("worker", "/up")]
  const sent = [check("Web "), check("api")]

  test("was stored where what is read says so, and what was typed since is over that", () => {
    const now = [check("api"), check("web")]
    expect(carried(sent, on, now, [sent])).toEqual(now)
    expect(carried([...sent, check("new")], on, now, [sent])).toEqual([...now, check("new")])
    // Put back as it was before: it is not what is saved now.
    expect(carried(on, on, now, [sent])).toEqual([check("web"), check("worker", "/up")])
    expect(carried({ port: 1 }, { port: 1 }, { port: 2 }, [{ port: 2 }])).toEqual({ port: 1 })
  })

  test("was not where it does not, and is still to be saved", () => {
    const now = [check("web", "/health"), check("worker", "/up")]
    expect(carried(sent, on, now, [sent])).toEqual([check("Web ", "/health"), check("api")])
    expect(carried({ port: 2 }, { port: 1 }, { port: 3 }, [{ port: 2 }])).toEqual({ port: 2 })
  })

  test("was not where only a row of the same name is there, which somebody else put in", () => {
    const [mine, theirs] = [check("new", "/mine"), check("new", "/theirs")]
    for (const before of [[], on]) {
      const went = [...before, mine]
      const now = [...before, theirs]
      expect(carried(went, before, now, [went])).toEqual([...now, mine])
      // Typed in since, and never into theirs.
      const typed = { ...mine, required: false }
      expect(carried([...before, typed], before, now, [went])).toEqual([...now, typed])
      // Taken out again since.
      expect(carried(before, before, now, [went])).toEqual(now)
      // Both are there.
      const both = [...now, { ...mine, attempts: 20 }]
      expect(carried(went, before, both, [went])).toEqual(both)
      expect(carried([...before, typed], before, both, [went])).toEqual([
        ...now,
        { ...typed, attempts: 20 },
      ])
    }
    const site = (username) => ({ hostname: "shop.example.com", protection: { username } })
    expect(carried([site("ann")], [], [site("bob")], [[site("ann")]])).toEqual([site("ann")])
  })

  test("was stored where the server sorts a list of words, writes it small or drops empty ones", () => {
    const rule = (...methods) => ({ name: "rule-1", match: { methods, pathPrefix: "/" } })
    const went = [rule("POST", "PUT", "PATCH", "DELETE")]
    const stored = [rule("DELETE", "PATCH", "POST", "PUT")]
    expect(carried(went, [], stored, [went])).toEqual(stored)
    const run = (...command) => ({ name: "up", kind: "command", config: { command } })
    const lines = [run("sh", "-c", "up", "")]
    expect(carried(lines, [], [run("sh", "-c", "up")], [lines])).toEqual([run("sh", "-c", "up")])

    const allow = (...people) => ({ allow: people })
    const sent = allow("Ann@Example.com")
    const now = allow("ann@example.com", "bob@example.com")
    expect(carried(sent, allow(), now, [sent])).toEqual(now)
    expect(carried(allow("Ann@Example.com", "eve"), allow(), now, [sent])).toEqual(
      allow("ann@example.com", "bob@example.com", "eve"),
    )
    // Taken out again since, while somebody else put one in.
    expect(carried(allow(), allow(), now, [sent])).toEqual(allow("bob@example.com"))
    // A command is nearer to no other for having some of its words.
    const command = (...words) => ({ command: words })
    const typed = command("a", "b", "c")
    expect(carried(typed, command("a"), command("a", "b", "c", "d"), [typed])).toEqual(typed)
  })

  test("is told from what was there before by no more than the order of a command's words", () => {
    const check = (...command) => ({ name: "up", kind: "command", config: { command } })
    const [was, then] = [check("-c", "sh"), check("sh", "-c")]
    const other = check("z")
    other.name = "other"
    // Stored: what was put back since is typed over it. Not stored: it is still to be saved.
    expect(carried([was], [was], [then, other], [[then]])).toEqual([was, other])
    expect(carried([then], [was], [then, other], [[then]])).toEqual([then, other])
    expect(carried([then], [was], [was, other], [[then]])).toEqual([then, other])
    expect(carried(was.config, was.config, then.config, [then.config])).toEqual(was.config)
    // The order was wrong, and was put right in a second one that nobody heard of either.
    const right = check("sh", "-c", "up")
    const wrong = check("-c", "sh", "up")
    expect(carried([right], [], [wrong], [[wrong], [right]])).toEqual([right])
    expect(carried(right.config, was.config, wrong.config, [wrong.config, right.config])).toEqual(
      right.config,
    )
    const task = (...env) => [{ name: "migrate", env }]
    const both = task("HTTP_PROXY", "http_proxy")
    expect(carried(task("HTTP_PROXY"), task("HTTP_PROXY"), both, [both])).toEqual(
      task("HTTP_PROXY"),
    )
    // The server drops an empty line. What it says now is not what it said before, so it was stored.
    const line = { command: ["sh", "-c", ""] }
    expect(carried(was.config, was.config, then.config, [line])).toEqual(was.config)
  })

  test("was stored where the server writes a field otherwise, or puts something to it", () => {
    const site = (more) => ({ hostname: "shop.example.com", https: true, ...more })
    const [plain, guarded] = [site(), site({ protection: { username: "ann" } })]
    const stored = site({ protection: { username: "ann", hash: "$2y$" } })
    // Taken off again since, and left as it was typed.
    expect(carried([plain], [plain], [stored], [[guarded]])).toEqual([plain])
    expect(carried([guarded], [plain], [stored], [[guarded]])).toEqual([stored])
    const to = (redirectTo) => site({ redirectTo })
    expect(carried([plain], [plain], [to("www.x.io")], [[to("WWW.x.io")]])).toEqual([plain])
    // Two fields of which one was read before: what went out has to be nearer in more than a word.
    const check = (path, ...command) => ({ name: "up", config: path, command })
    const [was, went] = [check("/Up", "a", "b"), check("/up", "a", "b")]
    const now = check("/Up", "b", "a")
    expect(carried([went], [was], [now], [[went]])).toEqual([check("/up", "b", "a")])
  })

  test("of a list of words is told word by word", () => {
    // Not stored, and somebody else put in two of the three.
    expect(carried(["a", "b", "c"], [], ["a", "b"], [["a", "b", "c"]])).toEqual(["a", "b", "c"])
    // Stored, and put back since, while somebody else put one in.
    expect(carried(["x"], ["x"], ["y", "z"], [["y"]])).toEqual(["z", "x"])
    expect(carried([], [], ["a", "b", "c"], [["a"]])).toEqual(["b", "c"])
    // Three were taken out, and somebody else took out two.
    expect(carried(["d"], ["a", "b", "c", "d"], ["c", "d"], [["d"]])).toEqual(["d"])
    // One that was there all along, and is taken out by somebody else.
    expect(carried(["a", "b"], ["a"], [], [["a", "b"]])).toEqual(["b"])
    // The second of two is the one that was stored, as the server writes it.
    const sent = [["Ann@example.com"], ["Ann@example.com", "Bob@example.com"]]
    const now = ["ann@example.com", "bob@example.com", "eve@example.com"]
    expect(carried(sent[1], [], now, sent)).toEqual(now)
    // Sent in two spellings, of which the last one is the one that is typed.
    const spelled = [["Ann@example.com"], ["ANN@example.com"]]
    expect(carried(spelled[1], [], ["ann@example.com"], spelled)).toEqual(["ann@example.com"])
    // An address has more than one spelling.
    const rule = (network) => [{ name: "rule-1", match: { clientFrom: [network] } }]
    const stored = rule("2001:db8::/32")
    expect(carried(rule("2001:DB8:0:0::/32"), [], stored, [rule("2001:DB8:0:0::/32")])).toEqual(
      stored,
    )
    expect(carried(["2001:0db8::1"], [], ["2001:db8::1", "::1"], [["2001:0db8::1"]])).toEqual([
      "2001:db8::1",
      "::1",
    ])
    // Two ranges of one address are two.
    expect(carried(["2001:DB8::/32"], [], ["2001:db8::/48"], [["2001:DB8::/32"]])).toEqual([
      "2001:db8::/48",
      "2001:DB8::/32",
    ])
    // Put right since to what the server says anyway, and by two people to the same.
    expect(carried(["2001:db8::1", "b"], [], ["2001:db8::1"], [["2001:0db8::1"]])).toEqual([
      "2001:db8::1",
      "b",
    ])
    expect(carried(["http_proxy", "X"], ["HTTP_PROXY"], ["http_proxy"])).toEqual([
      "http_proxy",
      "X",
    ])
  })

  test("leaves a field that was emptied since as it is", () => {
    const site = (more) => ({ hostname: "shop.example.com", https: true, ...more })
    const went = site({ protection: { username: "ann" } })
    // Stored, and changed by somebody else, so that it does not say all that went out.
    const now = site({ protection: { username: "ann" }, https: false, redirectTo: "www" })
    expect(carried([site()], [], [now], [[went]])).toEqual([site({ redirectTo: "www" })])
    expect(carried([site({ protection: undefined })], [], [now], [[went]])).toStrictEqual([
      site({ redirectTo: "www" }),
    ])
    // One that never held anything says nothing about theirs.
    expect(carried([site({ tunnel: undefined, allow: [] })], [], [now], [[site()]])).toEqual([
      site({ protection: now.protection, redirectTo: "www" }),
    ])
    // Nor does one of another address.
    const other = { ...went, hostname: "other.example.com" }
    const open = { ...other, protection: undefined }
    expect(carried([site(), open], [], [now], [[site(), other]])).toEqual([
      site({ protection: now.protection, redirectTo: "www" }),
      open,
    ])
  })

  test("is the one of several that what is read is nearest to", () => {
    const later = [check("Web "), check("api", "/health")]
    const now = [check("api"), check("web")]
    expect(carried(later, on, now, [sent, later])).toEqual([check("api", "/health"), check("web")])
  })
})
