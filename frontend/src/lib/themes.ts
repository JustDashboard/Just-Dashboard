/**
 * Dark. Only dark.
 *
 * This was a registry of twelve named palettes, then one palette in two modes,
 * and is now one palette. The light mode was removed rather than left to rot:
 * every tinted surface, every status hue, every chart colour and every terminal
 * ANSI slot had to be chosen twice and checked twice, and the second set was
 * seen by almost nobody — this is a console you keep open beside the thing you
 * are fixing, not a document you print.
 *
 * What is left is the one line of bootstrap the document still needs. It is
 * kept as a script rather than hard-coded into the markup because the class is
 * also what the generated shadcn primitives' `dark:` variants key off, and the
 * root element has to carry it before anything paints either way.
 */

/** Where the removed preference used to be kept. Cleared on first load. */
export const THEME_STORAGE_KEY = "just-dashboard.theme"

/**
 * Where "Pause animations" is kept: this browser's, like the reduced-motion
 * setting it stands beside, and not the account's. `MOTION_PAUSED` is the one
 * value it holds; anything else, or nothing, is motion as designed.
 */
export const MOTION_STORAGE_KEY = "just-dashboard.motion"
export const MOTION_PAUSED = "paused"

/** Where "Reduce transparency" is kept, the same way, with its one value. */
export const GLASS_STORAGE_KEY = "just-dashboard.glass"
export const GLASS_SOLID = "solid"

/** Where "Floating sidebar" is kept, the same way. Floating is the design, so the value is the other. */
export const SIDEBAR_STORAGE_KEY = "just-dashboard.sidebar"
export const SIDEBAR_FLUSH = "flush"

/**
 * Inlined in <head>, before anything paints.
 *
 * It puts `.dark` on the root so the `dark:` variants resolve, and tells the
 * browser the page is dark so its own form controls, scrollbars and
 * `color-scheme`-derived defaults match. It puts back what this browser asked
 * for in Appearance (`components/account/appearance.tsx`), `data-motion="paused"`
 * ("Pause animations", `components/shell/motion-pause.ts`), `data-glass="solid"`
 * ("Reduce transparency", `components/shell/solid-glass.ts`) and
 * `data-shell="flush"` ("Floating sidebar" switched off,
 * `components/shell/flush-sidebar.ts`), so a paused page never starts moving and
 * then stops, a solid one never shows glass first and a sidebar never jumps to
 * the edge. And it drops the stored light/dark choice from anyone upgrading, so
 * the key does not sit in localStorage forever meaning nothing.
 *
 * Storage is read last and inside the `try`: a browser that refuses it (a
 * private window, site data blocked) still gets the class, and is simply drawn
 * as designed.
 */
export function themeBootstrapScript(): string {
  const restore = (key: string, value: string, attribute: string) =>
    `if(localStorage.getItem(${JSON.stringify(key)})===${JSON.stringify(value)})` +
    `d.setAttribute(${JSON.stringify(attribute)},${JSON.stringify(value)});`
  return (
    `(function(){var d=document.documentElement;` +
    `d.classList.add("dark");d.style.colorScheme="dark";` +
    // Before the storage reads: San Francisco spaces its own letters (`--track-*`).
    `if(/^(Mac|iP)/.test(navigator.platform))d.setAttribute("data-face","system");` +
    `try{${restore(MOTION_STORAGE_KEY, MOTION_PAUSED, "data-motion")}` +
    `${restore(GLASS_STORAGE_KEY, GLASS_SOLID, "data-glass")}` +
    `${restore(SIDEBAR_STORAGE_KEY, SIDEBAR_FLUSH, "data-shell")}` +
    `localStorage.removeItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch(e){}})()`
  )
}
