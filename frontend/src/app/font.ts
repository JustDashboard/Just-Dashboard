import localFont from "next/font/local"

/*
 * The interface face away from Apple's own machines, where the system draws San
 * Francisco itself: SF may not be served to a browser, and Inter is the free
 * face closest to it. Bundled, so builds and running servers need no font CDN.
 *
 * Only the Latin upright is declared here, because every file one `localFont`
 * call names is preloaded. Its italic, the other alphabets, the symbols and the
 * code face are in `./fonts.css`, each fetched when a page first draws a
 * character it holds. This call also makes the metric-matched fallback that
 * keeps lines from moving when the file arrives.
 */
export const inter = localFont({
  src: [{ path: "./fonts/Inter-latin.woff2", weight: "100 900", style: "normal" }],
  variable: "--font-inter",
  display: "swap",
})
