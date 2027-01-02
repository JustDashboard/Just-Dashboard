import { expect, test } from "bun:test"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { CopyIdentifier } from "./copy"

test("a suffix names the full value and cannot submit a surrounding form", () => {
  const face = renderToStaticMarkup(
    h(CopyIdentifier, { value: "nginx.service", display: ".service" }),
  )
  expect(face).toContain('aria-label="Copy nginx.service"')
  expect(face).toContain(">.service<")
  expect(face).toContain('type="button"')
})

test("a framed identifier keeps the algorithm and the value in one control", () => {
  const face = renderToStaticMarkup(
    h(CopyIdentifier, {
      value: "abc123",
      framed: true,
      display: (copied) => (copied ? "Copied" : "SHA256 abc123"),
      label: "Copy SHA256 abc123",
    }),
  )
  expect(face).toContain('type="button"')
  expect(face).toContain('aria-label="Copy SHA256 abc123"')
  expect(face).toContain(">SHA256 abc123<")
  expect(face.match(/<button/g)).toHaveLength(1)
})
