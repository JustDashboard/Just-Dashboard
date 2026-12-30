import { expect, test } from "bun:test"
import { displayKeysyms } from "./vms-display"

test("the guest keyboard sends one X11 keysym per printable code point", () => {
  expect(displayKeysyms("A éΩ")).toEqual([0x41, 0x20, 0xe9, 0x010003a9])
  expect(displayKeysyms("😀")).toEqual([0x0101f600])
})

test("typed text cannot invoke control keys or send unmatched surrogate halves", () => {
  expect(displayKeysyms("\t\n\r\u001b\u007f\u0085\ud800")).toEqual([])
  expect(displayKeysyms("x\u0000y")).toEqual([0x78, 0x79])
})
