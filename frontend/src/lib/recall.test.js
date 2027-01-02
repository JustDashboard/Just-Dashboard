import { afterAll, beforeEach, expect, test } from "bun:test"
import { answers } from "./answers"
import { get, post } from "./api"
import { nameOf, recall, rememberMade } from "./recall"
import { lastRead, noteRead } from "../components/database/redis/own-reads"

const realFetch = globalThis.fetch
let sent = 0
beforeEach(() => {
  answers.forget()
  sent = 0
  globalThis.fetch = () => {
    sent++
    return new Promise(() => {})
  }
})
afterAll(() => {
  answers.forget()
  globalThis.fetch = realFetch
})

const keep = (address, value) => {
  const text = JSON.stringify(value)
  answers.keep(address, { text, size: text.length }, answers.mark())
}

test("a plain read is answered with what its address answered last, and nothing is sent", () => {
  keep("/deploy/7?view=full", { name: "web" })
  const read = (signal) => get("/deploy/7", { view: "full" }, signal)
  expect(recall(read, []).data).toEqual({ name: "web" })
  expect(recall((signal) => get("/deploy/8", undefined, signal), [])).toEqual({})
  expect(sent).toBe(0)
})

test("what the reader does with its answer is done again, with the values it has now", () => {
  keep("/rows", [1, 2, 3])
  const over = (least) => (signal) =>
    get("/rows", undefined, signal).then((rows) => rows.filter((row) => row > least))
  expect(recall(over(1), []).data).toEqual([2, 3])
  expect(recall(over(2), []).data).toEqual([3])
})

test("each recall reads its own copy", () => {
  keep("/rows", { list: [1] })
  const read = (signal) => get("/rows", undefined, signal)
  recall(read, []).data.list.push(2)
  expect(recall(read, []).data).toEqual({ list: [1] })
})

test("a read that hangs on another is followed through both", () => {
  keep("/one", { id: 5 })
  keep("/two/5", "five")
  const read = (signal) =>
    get("/one", undefined, signal).then(({ id }) => get(`/two/${id}`, undefined, signal))
  expect(recall(read, []).data).toBe("five")
  answers.refused("/two/5", { status: 404 })
  expect(recall(read, [])).toEqual({})
})

test("an async read is stopped at its first await and drawn from what it made before", async () => {
  let ran = 0
  const read = async (signal) => {
    const rows = await get("/rows", undefined, signal)
    ran++
    return rows.length
  }
  keep("/rows", [1, 2])
  expect(recall(read, ["x"])).toEqual({})
  const name = nameOf(read, ["x"])
  expect(name.reads).toEqual(["/rows"])
  rememberMade(name, 2, { size: 10 }, answers.mark())
  expect(recall(read, ["x"]).data).toBe(2)
  // Another identity is another question.
  expect(recall(read, ["y"])).toEqual({})
  await new Promise((done) => setTimeout(done, 5))
  expect(ran).toBe(0)
  expect(sent).toBe(0)
  answers.changed("/anything")
  expect(recall(read, ["x"])).toEqual({})
})

test("a plain read has no name of its own: its answers are what is kept", () => {
  expect(nameOf((signal) => get("/rows", undefined, signal), [])).toBeUndefined()
  // Nor has one whose identity is an object, which words cannot tell from another.
  expect(nameOf(async (signal) => get("/rows", undefined, signal), [{}])).toBeUndefined()
})

test("a result made after an await also depends on the later addresses", () => {
  const read = async (signal) => {
    const first = await get("/rows", undefined, signal)
    return get(`/details/${first.id}`, undefined, signal)
  }
  const asked = nameOf(read, [])
  expect(asked.reads).toEqual(["/rows"])
  keep("/rows", { id: 5 })
  keep("/details/5", { name: "before" })
  const said = new Map([
    ["/rows", {}],
    ["/details/5", {}],
  ])
  const remember = () => rememberMade(asked, "before", { size: 30, said }, answers.mark())
  remember()
  expect(recall(read, []).data).toBe("before")
  keep("/details/5", { name: "before" })
  expect(recall(read, []).data).toBe("before")
  keep("/details/5", { name: "changed" })
  expect(recall(read, [])).toEqual({})
  remember()
  answers.refused("/details/5", { status: 404 })
  expect(recall(read, [])).toEqual({})
  remember()
  expect(recall(read, [])).toEqual({})
})

test("nothing but a read is answered, and nothing else is sent", () => {
  keep("/run", { ok: true })
  expect(recall(() => post("/run", {}), [])).toEqual({})
  expect(recall(() => Promise.resolve(3), [])).toEqual({})
  expect(
    recall(() => {
      throw new Error("no selection")
    }, []),
  ).toEqual({})
  expect(sent).toBe(0)
})

test("a read that notes what it looked at notes nothing while it is only remembered", () => {
  keep("/databases/4/keys", ["user:1"])
  const read = (signal) =>
    get("/databases/4/keys", undefined, signal).then((keys) => {
      for (const key of keys) noteRead(4, 0, key)
      return keys
    })
  expect(recall(read, []).data).toEqual(["user:1"])
  expect(lastRead(4, 0, "user:1")).toBeUndefined()
})
