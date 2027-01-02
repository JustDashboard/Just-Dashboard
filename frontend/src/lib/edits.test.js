import { describe, expect, test } from "bun:test"
import {
  afterSave,
  carried,
  moved,
  edited,
  left,
  sameRows,
  since,
  standing,
  stillOpen,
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
    const row = (hostname, https = true) => ({ hostname, https })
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
    const says = (value) => JSON.stringify(value || undefined)
    const draft = { port: 3000, user: "" }
    expect(carried(draft, { port: 3000 }, { port: 3000, user: "app" }, [], says)).toEqual({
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
    const stored = { ...mine, id: 4 }
    expect(carried([...on, mine], on, [...on, stored])).toEqual([...on, stored])
    // And of two that say the same only one of them is.
    expect(carried([mine, mine], [], [stored])).toEqual([stored, mine])
  })

  test("is one with a row of its address, of which there can be only one", () => {
    const site = (more) => ({ hostname: "shop.example.com", https: true, ...more })
    const mine = site({ protection: { username: "ann" } })
    const theirs = site({ protection: { username: "bob", hash: "$2y$" }, tunnel: true })
    expect(carried([mine], [], [theirs])).toEqual([{ ...theirs, protection: mine.protection }])
    expect(carried([site()], [], [theirs])).toEqual([theirs])
    // What is off was put in as well, also where the form takes that for nothing.
    const says = (value) => JSON.stringify(value || undefined)
    const off = site({ https: false })
    expect(carried([off], [], [theirs], [], says)).toEqual([{ ...theirs, https: false }])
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
    // One of which no address was typed yet is nobody else's.
    const blank = { https: true }
    expect(carried([blank], [], [theirs])).toEqual([theirs, blank])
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
    // Two who each took out the other one. An empty list would let in everybody.
    const allow = (...allow) => ({ allow })
    const both = allow("10.0.0.1", "10.0.0.2")
    expect(carried(allow("10.0.0.2"), both, allow("10.0.0.1"))).toEqual(allow("10.0.0.2"))
    expect(carried(allow(), both, allow("10.0.0.1"))).toEqual(allow())
    expect(carried(allow("10.0.0.2"), both, allow())).toEqual(allow())
    const typed = { command: ["sh", "-c", "up --fast"] }
    expect(carried(typed, { command: ["sh", "-c", "up"] }, { command: ["bash"] })).toEqual(typed)
  })
})

describe("a save nobody heard of", () => {
  const check = (name, path = "/") => ({ name, kind: "http", path })
  const on = [check("web"), check("worker", "/up")]
  const sent = [check(" web "), check("api")]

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
    expect(carried(sent, on, now, [sent])).toEqual([check("web", "/health"), check("api")])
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
    // Some of its words in another is not that command.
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
    // Two fields of which one was read before: each tells by itself.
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

  test("is not taken for stored because somebody else did some of the same", () => {
    const rule = (name, match) => ({ name, match, action: { kind: "block", status: 403 } })
    const [one, two, three] = ["r1", "r2", "r3"].map((name) => rule(name, { pathPrefix: "/" }))
    const limited = rule("r1", { pathPrefix: "/", clientFrom: ["10.0.0.1"] })
    // Both take the same one out. What else was done here is still to be saved.
    const went = [one, three]
    expect(carried(went, [one, two], [limited], [went])).toEqual([limited, three])
    const asked = [rule("r1", { pathPrefix: "/", userAgent: "curl" })]
    expect(carried(asked, [one, two], [one], [asked])).toEqual(asked)
    // Somebody else changes other fields of the same rows, or takes out one of two.
    const named = (name, config) => ({ name, kind: "http", config: { path: "/", ...config } })
    const [api, db, web] = ["api", "db", "web"].map((name) => named(name))
    const typed = [api, named("web", { path: "/health" })]
    const now = [named("api", { port: 80 }), named("web", { attempts: 30 })]
    expect(carried(typed, [api, web], now, [typed])).toEqual([
      now[0],
      named("web", { path: "/health", attempts: 30 }),
    ])
    expect(carried([web], [api, db, web], [api, named("web", { port: 80 })], [[web]])).toEqual([
      named("web", { port: 80 }),
    ])
    const job = (resourceId, config) => ({
      kind: "backup",
      resourceKind: "job",
      resourceId,
      config,
    })
    const older = [job("1", { age: 24 }), job("3", { age: 1 })]
    const theirs = [job("1", { age: 24, restore: true }), job("3", { age: 24, before: false })]
    expect(
      carried(older, [job("1", { age: 24 }), job("3", { age: 24, before: true })], theirs, [older]),
    ).toEqual([theirs[0], job("3", { age: 1 })])
    // A method taken off, and read again after the tab was loaded anew: no field says so then.
    const open = [rule("r1", { pathPrefix: "/" })]
    const match = { pathPrefix: "/", methods: ["POST"] }
    expect(
      carried(open, [rule("r1", match)], [rule("r1", { ...match, userAgent: "curl" })], [open]),
    ).toEqual([rule("r1", { pathPrefix: "/", userAgent: "curl" })])
  })

  test("says of each row which it is, also where one took the name of another", () => {
    const secret = (variable, step = "build") => ({ variable, step })
    const [a, b] = [secret("A"), secret("B")]
    // Another in the place of one: stored, in two saves of which only the first was.
    expect(carried([b], [a], [a, b], [[a, b], [b]])).toEqual([b])
    // Put in by somebody else as well, where the one it took the place of is still there.
    expect(carried([b], [a], [a, b], [[b]])).toEqual([b])
    expect(carried([b], [a], [a, b])).toEqual([b])
    // Renamed here, and the name given to something else by somebody else.
    const renamed = check("site", "/up")
    const now = [check("web"), check("worker", "/up"), check("site", "/theirs")]
    expect(carried([on[0], renamed], on, now, [[on[0], renamed]])).toEqual([on[0], renamed, now[2]])
    // Stored, and then the old name given to another one by somebody else.
    const typed = [on[0], { ...renamed, required: true }]
    const both = [on[0], check("worker", "/other"), typed[1]]
    expect(carried([on[0], renamed], on, both, [[on[0], renamed]])).toEqual(both)
    expect(carried([on[0]], on, both.slice(0, 2).concat(renamed), [[on[0], renamed]])).toEqual(
      both.slice(0, 2),
    )
    // The first of two saves was stored, and what was put in with it was edited since.
    const site = { ...check("site"), required: true }
    expect(
      carried([site], [on[0]], [on[0], check("site")], [[on[0], check("site")], [check("site")]]),
    ).toEqual([site])
    // Put in, stored, and taken out again. Or never stored, and put in again by somebody else.
    expect(carried(on, on, [...on, check("new")], [[...on, check("new")]])).toEqual(on)
    // Moved here, and put back since: the order is what was typed last.
    const turned = [on[1], on[0]]
    const later = [turned[0], check("web", "/health")]
    expect(carried(on, on, later, [turned])).toEqual([later[1], later[0]])
    const moved = [on[1], check("web", "/health")]
    expect(carried(moved, on, [on[0], check("worker", "/x")], [turned])).toEqual([
      check("worker", "/x"),
      moved[1],
    ])
  })

  test("says of each row which it is, followed from one save to the next", () => {
    // Taken out again after it was stored with something the server put to it.
    const host = (hostname, more) => ({ hostname, https: true, port: 80, ...more })
    const [shop, blog, docs] = ["shop.io", "blog.io", "docs.io"].map((name) => host(name))
    const locked = host("shop.io", { protection: { username: "ann" } })
    const stored = host("shop.io", { protection: { username: "ann", hash: "$2y$" } })
    expect(carried([blog, docs], [shop, blog], [stored, blog, docs], [[locked, blog]])).toEqual([
      blog,
      docs,
    ])
    // Given a name that went out, and edited after that: it is followed from one to the next.
    const [job, web, old] = [check("job"), check("web"), check("old", "/x")]
    const sync = check("Sync", "/x")
    const edit = check("Sync", "/")
    expect(
      carried([web, edit], [job, web, old], [job, web, { ...sync, id: 4 }], [[job, web, sync]]),
    ).toEqual([web, { ...edit, id: 4 }])
    // Edited in one save and given another name in the next, and edited by somebody else since.
    const [went, api] = [check("web", "/z"), check("api", "/z")]
    expect(carried([api], [web], [check("api", "/q")], [[went], [api]])).toEqual([api])
    // Its name taken by another one, which is not the one it was.
    const theirs = { ...web, attempts: 30 }
    const other = check("web", "/x")
    const site = check("site")
    expect(carried([other, site], [web], [theirs], [[site]])).toEqual([
      other,
      { ...site, attempts: 30 },
    ])
    // Taken out, and put in again.
    expect(carried([other], [web], [theirs], [[]])).toEqual([{ ...other, attempts: 30 }])
  })

  test("is told field by field, by what the server makes of it", () => {
    const is = (draft, on, now, ...sent) =>
      carried(
        { is: draft },
        { is: on },
        { is: now },
        sent.map((one) => ({ is: one })),
      ).is
    // A host is written small by the server, once it went out. A path in small letters is another.
    const host = (hostname) => ({ hostname })
    const typed = host("WWW.x.io")
    expect(carried(typed, {}, host("www.x.io"), [typed])).toEqual(host("www.x.io"))
    expect(carried(typed, {}, host("www.x.io"))).toEqual(typed)
    const [went, now] = [
      { ...typed, port: 1 },
      { ...host("www.x.io"), port: 2 },
    ]
    expect(carried(went, { ...host("a.io"), port: 1 }, now, [went])).toEqual(now)
    expect(is("/Up", "/", "/up", "/Up")).toBe("/Up")
    // Also where one word is both in one row.
    const row = { ...host("Shop"), path: "Shop" }
    expect(carried([row], [], [{ ...host("shop"), path: "shop" }])).toEqual([
      { ...host("shop"), path: "Shop" },
    ])
    // A blank that is being typed stays, and one that went out is dropped.
    const two = (name, port) => ({ name, port })
    expect(carried(two("web ", 1), two("web", 1), two("web", 2))).toEqual(two("web ", 2))
    expect(carried(two("web ", 1), two("web", 1), two("web", 2), [two("web ", 1)])).toEqual(
      two("web", 2),
    )
    // The words of a command in another order are another command.
    const line = (...command) => ({ command })
    expect(carried(line("a", "b"), line("x"), line("b", "a"), [line("a", "b")])).toEqual(
      line("a", "b"),
    )
    // What is set of a requirement are things of their own, also where two set the first of them.
    const config = (config) => ({ config })
    expect(carried(config({ required: true }), {}, config({ age: 24 }))).toEqual(
      config({ required: true, age: 24 }),
    )
    expect(
      carried(config({ required: true }), {}, config({ age: 24 }), [config({ required: true })]),
    ).toEqual(config({ required: true, age: 24 }))
    // Any other group is one value: a name and its password, a sign-in and where it is asked for.
    const lock = (username, hash) => ({ protection: { username, ...(hash && { hash }) } })
    const [ann, stored] = [lock("ann"), lock("ann", "$2y$")]
    expect(carried(ann, {}, stored, [ann])).toEqual(stored)
    expect(carried(lock("eve"), {}, stored, [ann])).toEqual(lock("eve", "$2y$"))
    expect(carried(ann, {}, lock("bob", "$2y$"), [ann])).toEqual(ann)
    expect(carried(ann, {}, lock("bob", "$2y$"))).toEqual(ann)
  })

  test("is no less an edit where a group or a row was gone in between", () => {
    const lock = (username) => ({ hostname: "a.io", https: true, protection: { username } })
    const open = { hostname: "a.io", https: true }
    // Taken out, and put back as it was. Somebody else has another there by now.
    expect(carried([lock("ann")], [lock("ann")], [lock("bob")], [[open]])).toEqual([lock("ann")])
    const [up, theirs] = [check("up"), check("up", "/theirs")]
    expect(carried([up], [up], [theirs], [[]])).toEqual([up])
    // Sent twice, and neither is known to be there. Theirs is another one.
    expect(carried([up], [], [theirs], [[up], [up]])).toEqual([theirs, up])
    // One line in another order is another command.
    const run = (...command) => ({ name: "up", command })
    expect(carried([run("a", "b")], [], [run("b", "a")])).toEqual([run("b", "a"), run("a", "b")])
    // Two that were given one address here. The one there is, is not both of them.
    const two = [open, { ...open, https: false }]
    expect(carried(two, [], [{ ...open, redirectTo: "www" }])).toEqual([
      { ...open, redirectTo: "www" },
      two[1],
    ])
    // Put in, taken out, and put in again.
    expect(carried([up], [], [theirs], [[up], []])).toEqual([theirs, up])
    expect(carried([lock("ann")], [], [lock("bob")], [[lock("ann")], []])).toEqual([lock("ann")])
    // Put in for another that was like it. What that one said is nothing this one ever did.
    const [blog, shop] = ["blog.io", "shop.io"].map((hostname) => ({
      hostname,
      https: true,
      on: 1,
    }))
    const off = { ...shop, https: false }
    expect(carried([shop], [blog], [off], [[shop]])).toEqual([shop])
    const env = (name, ...env) => ({ name, command: "run", timeoutSeconds: 60, env })
    expect(carried([env("b")], [env("a", "X")], [env("b", "X", "Y")], [[env("b")]])).toEqual([
      env("b", "Y"),
    ])
    // Put in and taken out again, and it says something else by now: whoever put it in, it is seen.
    expect(carried([], [], [theirs], [[up]])).toEqual([theirs])
    expect(carried([], [], [up], [[up]])).toEqual([])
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
    const says = (value) => JSON.stringify(value && Object.keys(value).length === 0 ? null : value)
    const none = site({ tunnel: undefined, allow: [] })
    const theirs = [site({ allow: ["::1"], tunnel: true })]
    expect(carried([none], [], theirs, [[site()]], says)).toEqual(theirs)
    expect(carried([none], [], theirs, [], says)).toEqual(theirs)
    // Nor does one of another address.
    const other = { ...went, hostname: "other.example.com" }
    const open = { ...other, protection: undefined }
    expect(carried([site(), open], [], [now], [[site(), other]])).toEqual([
      site({ protection: now.protection, redirectTo: "www" }),
      open,
    ])
  })

  test("is the whole of a group that was put in, which is not mixed with theirs", () => {
    const access = (forwardAuth, hsts) => ({ allowFrom: [], forwardAuth, hsts })
    const mine = { provider: "authelia", verify: "http://a:9091", signIn: "https://a" }
    const others = { provider: "authentik", verify: "http://b:9000", previewsOnly: true }
    // Theirs is asked for on previews only. Mine is not, and that is nowhere in it.
    for (const theirs of [others, { ...mine, previewsOnly: true }]) {
      expect(carried(access(mine), access(), access(theirs))).toEqual(access(mine))
      expect(carried(access(mine), access(), access(theirs), [access(mine)])).toEqual(access(mine))
      // Also where it was taken out in between, and put back.
      expect(carried(access(mine), access(mine), access(theirs), [access()])).toEqual(access(mine))
    }
    const year = { maxAge: 31536000, includeSubDomains: true, preload: true }
    const minutes = access(undefined, { maxAge: 300 })
    expect(carried(minutes, access(), access(undefined, year))).toEqual(minutes)
    // Nor where somebody else goes on with theirs, however often that is read.
    const everywhere = access({ ...others, previewsOnly: undefined })
    const first = moved({ on: access(), value: access(mine) }, everywhere, true)
    expect(moved(first, everywhere, true)).toBe(first)
    const second = moved(first, access(others, year), true)
    expect(second.value).toEqual(access(mine, year))
    const third = moved(second, access({ ...others, signIn: "https://b" }, year), true)
    expect(third.value).toEqual(access(mine, year))
    // It is theirs once it says the same, and taken out here it is taken out.
    const taken = moved({ ...third, value: access(others, year) }, access(others, year), true)
    expect(taken).toEqual({ on: access(others, year), value: access(others, year) })
    const none = moved({ ...third, value: access() }, access(others), true)
    expect(none.value).toEqual(access())
    // In a row that two put in as well.
    const site = (protection) => [{ hostname: "a.io", https: true, protection }]
    const ann = site({ username: "ann", password: "x" })
    const begun = moved({ on: [], value: ann }, site({ username: "ann", hash: "$1" }), true)
    expect(begun.value).toEqual(ann)
    expect(moved(begun, site({ username: "bob", hash: "$2" }), true).value).toEqual(ann)
    // Where it was there all along each of its fields is one by itself.
    const on = access({ ...mine, signIn: "" })
    const now = access({ ...mine, signIn: "", previewsOnly: true })
    expect(carried(access(mine), on, now)).toEqual(access({ ...mine, previewsOnly: true }))
  })

  test("takes the old one of a row that was given another name, whatever it says by now", () => {
    const mount = (target, source, more) => ({ target, source, ownership: "managed", ...more })
    // Somebody else put in one that is the same as mine, and changed the one it was.
    const [old, mine] = [mount("/b", "s"), mount("/c", "s")]
    expect(carried([mine], [old], [mount("/b", "u"), mine])).toEqual([mine])
    // Or one of the same address. There can be only one of it.
    const host = (hostname, port) => ({ hostname, port, https: true })
    const now = [host("a.io", 80), host("b.io", 90)]
    expect(carried([host("b.io", 80)], [host("a.io", 80)], now)).toEqual([host("b.io", 80)])
    // What was not said of it here is as they have it, such as who may open it.
    const locked = { ...host("b.io", 90), protection: { username: "bob" } }
    expect(carried([host("b.io", 80)], [host("a.io", 80)], [now[0], locked])).toEqual([
      { ...locked, port: 80 },
    ])
    // Unless it was emptied here, on the way to that name.
    const went = [{ ...host("a.io", 80), redirectTo: "x.io" }]
    const turned = [went[0], { ...host("b.io", 80), redirectTo: "y.io" }]
    expect(carried([host("b.io", 80)], went, turned)).toEqual([host("b.io", 80)])
    // Or what was said of it went with the one here that had the name before.
    const tunnel = { ...host("b.io", 80), tunnel: true }
    const both = [host("a.io", 80), tunnel]
    expect(carried([host("b.io", 80)], both, [tunnel], [[both[0]]])).toEqual([host("b.io", 80)])
    // Or a check of that name that says the same.
    const [up, ready] = [check("up", "/up"), check("ready", "/up")]
    expect(carried([ready], [up], [check("up", "/theirs"), ready])).toEqual([ready])
    // The new name went out, and by now there is another under the old one.
    const other = [mount("/b", "u"), mine]
    expect(carried([mine], [old], other, [[mine]])).toEqual(other)
    // It went out under both, and the server put something to the first.
    expect(carried([mine], [], [{ ...old, id: 1 }, mine], [[old], [mine]])).toEqual([mine])
  })

  test("leaves one in a group as it is, also in a row that has no address", () => {
    const up = (port) => ({
      name: "up",
      kind: "http",
      config: { path: "/", ...(port && { port }) },
    })
    expect(carried([up()], [], [up(90)], [[up(80)]])).toEqual([up()])
    expect(carried([up()], [up(80)], [up(90)], [])).toEqual([up()])
    // A group with something the server put to it is the one that was put in.
    const host = (https, protection) => ({ hostname: "a.io", https, protection })
    const [bob, stored] = [{ username: "bob" }, { username: "bob", hash: "$2y$" }]
    expect(carried([host(true, bob)], [], [host(false, stored)])).toEqual([host(true, stored)])
    // Nothing was ever in it: it is theirs.
    expect(carried([up()], [], [up(90)], [[up()]])).toEqual([up(90)])
    const rule = (match) => ({ name: "rule-1", match: { pathPrefix: "/", ...match } })
    const went = rule({ userAgent: "curl", methods: ["GET"] })
    expect(
      carried([rule()], [], [rule({ userAgent: "bot", methods: ["GET", "PUT"] })], [[went]]),
    ).toEqual([rule()])
    // Another rule was the one that had it.
    const other = { name: "rule-2", match: { pathPrefix: "/other", userAgent: "curl" } }
    const bot = rule({ userAgent: "bot" })
    expect(carried([rule(), other], [], [bot], [[rule(), other]])).toEqual([bot, other])
  })

  test("is still not heard of where another saved only what it changed", () => {
    const on = { window: 10, keep: true, skew: false }
    const went = { ...on, skew: true }
    const before = { ...on, window: 20 }
    const open = stillOpen([before], on, went)
    expect(open).toEqual([{ ...before, skew: true }])
    // The window was put back before that. It is there after all.
    const now = { ...went, window: 20 }
    expect(moved({ on: went, value: went, sent: open }, now, true).value).toEqual(went)
    // What was written since is answered.
    const again = { ...on, window: 30 }
    expect(stillOpen([before], on, again)).toEqual([])
    // A form that holds something of a field it did not write, as it is hidden, was not asked there.
    const entry = (mode, columns = "") => ({ mode, columns })
    const [first, second] = [entry("masked", "users.email"), entry("none", "users.email")]
    const was = { 1: entry("none"), 2: entry("none") }
    const wrote = { ...was, 2: entry("branch") }
    const left = stillOpen([{ ...was, 1: first }], was, wrote)
    expect(left).toEqual([{ ...wrote, 1: first }])
    const draft = { on: wrote, value: { ...wrote, 1: second }, sent: left }
    expect(moved(draft, { ...wrote, 1: first }, true).value).toEqual({ ...wrote, 1: second })
  })

  test("is told in a long list as well, where each row is asked what it says but once", () => {
    const list = (at, path) => Array.from({ length: 128 }, (_, i) => check(`c${i}`, i < at && path))
    const [on, draft] = [list(0), list(4, "/d")]
    let asked = 0
    const says = (value) => {
      if (Array.isArray(value) || typeof value === "object") asked++
      return JSON.stringify(value)
    }
    const now = [...on.slice(0, 127), check("c127", "/z")]
    const sent = [list(1, "/a"), list(2, "/a"), list(3, "/a")]
    expect(carried(draft, on, now, sent, says)).toEqual([...draft.slice(0, 127), now[127]])
    expect(asked).toBeLessThanOrEqual(6 * 129)
  })

  test("is still not heard of where what is read was asked for before it", () => {
    const [on, went, put] = [42, 48, 42].map((memory) => ({ memory, pids: 100 }))
    const draft = { on, value: put, sent: [went] }
    // Somebody else changed the other field, and then the save is there after all.
    const before = { memory: 42, pids: 200 }
    const open = moved(draft, before, false)
    expect(open).toEqual({ on: before, value: before, sent: [{ memory: 48, pids: 200 }] })
    expect(moved(open, { memory: 48, pids: 200 }, true)).toEqual({
      on: { memory: 48, pids: 200 },
      value: { memory: 42, pids: 200 },
    })
    // One that was asked for after it says by itself what there is.
    expect(moved(draft, before, true)).toEqual({ on: before, value: before })
    expect(moved(draft, on, true)).toBe(draft)
    // What went out says what was there. It went out all the same.
    const [off, turned] = [{ automatic: false }, { automatic: true }]
    const late = moved({ on: off, value: turned, sent: [off] }, turned, false)
    expect(moved(late, off, true)).toEqual({ on: off, value: turned })
    // The second emptied what the first had put in, and it is put in again after the first is seen.
    const [full, empty] = [[{ name: "a", env: "X" }], [{ name: "a" }]]
    const seen = moved({ on: [], value: empty, sent: [full, empty] }, full, false)
    expect(seen).toEqual({ on: full, value: empty, sent: [full, empty] })
    expect(moved({ ...seen, value: full }, empty, true).value).toEqual(full)
  })

  test("is the last of several where that is the one that is there", () => {
    const later = [check(" web "), check("api", "/health")]
    const now = [check("api"), check("web")]
    expect(carried(later, on, now, [sent, later])).toEqual([check("api", "/health"), check("web")])
  })
})
