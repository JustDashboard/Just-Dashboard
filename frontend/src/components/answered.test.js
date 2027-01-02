import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Answered, useWaiting } from "./answered"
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

test("the bar waits with a remembered form unless its own save checks a revision", () => {
  function Save() {
    return (
      <button type="button" disabled={useWaiting("save")}>
        Save
      </button>
    )
  }
  const pending = { loading: true }
  const ready = { loading: false }
  const bar = (plan, policy) =>
    renderToStaticMarkup(
      <Answered by={plan} revisionProtected>
        {policy ? (
          <Answered by={policy}>
            <Save />
          </Answered>
        ) : (
          <Save />
        )}
      </Answered>,
    )
  expect(bar(pending)).not.toContain("disabled")
  expect(bar(ready, pending)).toContain("disabled")
  expect(bar(pending, ready)).toContain("disabled")
  expect(bar(ready, ready)).not.toContain("disabled")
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
