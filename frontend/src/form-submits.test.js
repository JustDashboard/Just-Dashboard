import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/*
  A form of several fields is sent by Enter only where a button of its own submits it. The command
  of a dialog stands in its footer, outside of the form: it submits it by name
  (`type="submit" form={id}`), and where Save is the page's bar the form holds a hidden one.
*/

const root = fileURLToPath(new URL(".", import.meta.url))
const sources = readdirSync(root, { recursive: true })
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => [file, readFileSync(join(root, file), "utf8")])

/** The forms of a file that answer to a submit nothing in it can press. */
function unsent(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
  return [...text.matchAll(/<form\b([\s\S]*?)<\/form>/g)]
    .map(([whole]) => whole)
    .filter((form) => {
      if (!/\bonSubmit=/.test(form) || /type="submit"/.test(form)) return false
      const id = /^<form\b[^>]*?\bid=(\{[^}]*\}|"[^"]*")/.exec(form)?.[1]
      return !(id && text.includes('type="submit"') && text.includes(`form=${id}`))
    })
}

test("every form can be sent by Enter", () => {
  expect(sources.length).toBeGreaterThan(500)
  expect(sources.filter(([, text]) => unsent(text).length > 0).map(([file]) => file)).toEqual([])
})

test("a form that no button submits is found", () => {
  const form = (inside, id = "") => `<form ${id} onSubmit={save}>${inside}</form>`
  expect(unsent(form("<Input /><Input />"))).toHaveLength(1)
  expect(unsent(form("<Input /><Button onClick={save}>Save</Button>"))).toHaveLength(1)
  expect(unsent(form('<Input /><button type="submit" hidden />'))).toEqual([])
  const footer = '<Button type="submit" form={id}>Save</Button>'
  expect(unsent(footer + form("<Input />", "id={id}"))).toEqual([])
  expect(unsent(footer + form("<Input />", "id={other}"))).toHaveLength(1)
})
