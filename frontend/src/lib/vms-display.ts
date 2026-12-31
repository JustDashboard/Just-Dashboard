// The touch keyboard reports committed text, not physical keys. X11
// represents printable Latin-1 directly and other characters as Unicode
// keysyms. Special keys have separate, explicit controls.
export function displayKeysyms(text: string) {
  const keys: number[] = []
  for (const character of text) {
    const point = character.codePointAt(0)!
    if (point < 0x20 || (point >= 0x7f && point < 0xa0) || (point >= 0xd800 && point <= 0xdfff))
      continue
    keys.push(point <= 0xff ? point : 0x01000000 | point)
  }
  return keys
}
