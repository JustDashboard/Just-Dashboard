/**
 * The code face, for what draws text itself: the terminal and the code editor
 * take a font by name and measure it once, so neither can read `--font-mono`.
 * Keep the list with the one in `app/globals.css`.
 */
const CODE_FONT =
  'ui-monospace, "SF Mono", SFMono-Regular, "Geist Mono", Menlo, Monaco, Consolas, "Liberation Mono", monospace'
const SYSTEM_FONT = CODE_FONT.replace('"Geist Mono", ', "")

let ready: Promise<string> | undefined

/** Every pane in this document measures the same face, even after a timeout. */
export function codeFont() {
  return (ready ??= loadCodeFont())
}

/**
 * A stalled download must not hold up the terminal socket or the editor.
 * Leave the file out of the fallback stack: a late swap would move the text
 * under a caret whose cell width was measured in the system face.
 */
async function loadCodeFont() {
  if (CSS.supports("font", "-apple-system-body")) return SYSTEM_FONT
  let timer: number | undefined
  try {
    const faces = await Promise.race([
      document.fonts.load('13px "Geist Mono"'),
      new Promise<null>((resolve) => {
        timer = window.setTimeout(() => resolve(null), 1000)
      }),
    ])
    if (faces?.length) return CODE_FONT
  } catch {
    // A refused font is no reason to refuse the workspace.
  } finally {
    window.clearTimeout(timer)
  }
  return SYSTEM_FONT
}
