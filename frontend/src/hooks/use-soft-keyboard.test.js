import { expect, test } from "bun:test"
import { keyboardUp } from "./use-soft-keyboard"

const phone = { width: 390, height: 844 }

test("a keyboard is a field being typed in and a screen that lost its foot to it", () => {
  expect(keyboardUp(phone, { width: 390, height: 508 }, true)).toBe(true)
  // The same field with a real keyboard, or with the touch one put away.
  expect(keyboardUp(phone, phone, true)).toBe(false)
  // The browser's address bar comes back while the field holds the focus.
  expect(keyboardUp(phone, { width: 390, height: 760 }, true)).toBe(false)
  // A shorter screen nobody is typing on is a window that was resized.
  expect(keyboardUp(phone, { width: 390, height: 508 }, false)).toBe(false)
})

test("turning the phone while typing keeps the keyboard's answer", () => {
  expect(keyboardUp(phone, { width: 844, height: 170 }, true)).toBe(true)
  expect(keyboardUp(phone, { width: 844, height: 390 }, false)).toBe(false)
})
