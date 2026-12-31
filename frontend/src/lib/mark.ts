/*
 * A part of a page saying something of itself to a box around it, for the stylesheet to read.
 *
 * The other way is `:has()`, which asks the box. A browser cannot keep that question small when
 * the box is a page or one of its blocks: whatever is added to it or taken from it, a row or a
 * figure, has all of it restyled, some 1,500 elements for one. A mark is put on once, by a ref,
 * so before the page is painted, and is taken off with the part that asked for it.
 */

const held = new WeakMap<Element, Map<string, number>>()

/** Puts the attribute on the element for as long as one caller wants it. Returns what lets it go. */
export function mark(element: Element, attribute: string): () => void {
  const wanted = held.get(element) ?? new Map<string, number>()
  held.set(element, wanted)
  const count = (by: number) => {
    const now = (wanted.get(attribute) ?? 0) + by
    wanted.set(attribute, now)
    element.toggleAttribute(attribute, now > 0)
  }
  count(1)
  return () => count(-1)
}
