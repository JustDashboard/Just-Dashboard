import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Answered } from "./answered"
import { SettingForm, SettingSection } from "./settings/setting-card"

const form = (
  <SettingForm name="Limits" canEdit onSave={async () => true}>
    <SettingSection title="Limits">
      <input />
    </SettingSection>
  </SettingForm>
)
const section = <SettingSection title="Records">12</SettingSection>

test("a form nobody has answered for is drawn and cannot be typed in", () => {
  const waiting = renderToStaticMarkup(
    <Answered by={[{ loading: false }, { loading: true }]}>{form}</Answered>,
  )
  expect(waiting).toContain("<input")
  expect(waiting).toMatch(/<form[^>]* inert=""/)
  expect(renderToStaticMarkup(<Answered by={{ loading: true }}>{section}</Answered>)).toMatch(
    /^<[^>]* inert=""/,
  )
})

test("an answered one can", () => {
  const answered = renderToStaticMarkup(<Answered by={{ loading: false }}>{form}</Answered>)
  expect(answered).not.toContain("inert")
  expect(renderToStaticMarkup(form)).not.toContain("inert")
})

test("anything but a settings section is held by a box around it", () => {
  const box = (loading) =>
    renderToStaticMarkup(
      <Answered by={{ loading }} boxed>
        <input />
      </Answered>,
    )
  expect(box(true)).toMatch(/^<div inert="" class="contents"><input/)
  expect(box(false)).toMatch(/^<div class="contents"><input/)
})
