import { expect, type Locator } from "@playwright/test"

/** Replace only the document under test. Browser shortcuts, bracket pairing
 * and auto-indentation can otherwise produce different input in each engine. */
export async function replaceEditorDocument(lines: Locator, value: string) {
  const actual = await lines.evaluate((node, text) => {
    type Editor = {
      getDomNode(): HTMLElement | null
      getValue(): string
      setValue(value: string): void
    }
    const { monaco } = window as unknown as { monaco: { editor: { getEditors(): Editor[] } } }
    const editor = monaco.editor.getEditors().find((entry) => entry.getDomNode()?.contains(node))
    if (!editor) throw new Error("The visible document has no mounted editor")
    editor.setValue(text)
    return editor.getValue()
  }, value)
  expect(actual).toBe(value)
  await expect(lines).toHaveText(value)
}
