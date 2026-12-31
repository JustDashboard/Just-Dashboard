/**
 * The code face, for what draws text itself: the terminal and the code editor
 * take a font by name and measure it once, so neither can read `--font-mono`.
 * Keep the list with the one in `app/globals.css`.
 */
export const CODE_FONT =
  'ui-monospace, "SF Mono", SFMono-Regular, "Geist Mono", Menlo, Monaco, Consolas, "Liberation Mono", monospace'

/**
 * Once the bundled face can be measured. A cell or a column measured in the
 * fallback stays that width after the file arrives, and every caret and
 * selection after it is off. A machine whose browser has the system's own code
 * face never fetches the file. A file that does not come is not an error: the
 * next face in the list is measured instead.
 */
export async function codeFontReady(): Promise<void> {
  if (CSS.supports("font", "-apple-system-body")) return
  try {
    await document.fonts.load('13px "Geist Mono"')
  } catch {}
}
