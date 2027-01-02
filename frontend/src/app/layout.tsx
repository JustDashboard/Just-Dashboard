import { Suspense } from "react"
import type { Metadata, Viewport } from "next"
import { headers } from "next/headers"
import { Toaster } from "@/components/ui/sonner"
import { AuthProvider } from "@/hooks/use-auth"
import { API_BASE } from "@/lib/api"
import { breakpointQuery } from "@/lib/breakpoints"
import { earlyReadsScript } from "@/lib/early-reads"
import { sessionProbeScript } from "@/lib/session-probe"
import { themeBootstrapScript } from "@/lib/themes"
import { EXCALIDRAW_ASSETS } from "@/lib/vendored"
import { inter } from "./font"
import "./globals.css"

// No title here: each of the pages below names its own tab (`login/layout.tsx`,
// `welcome/layout.tsx`, and the dashboard's layout from the address).
export const metadata: Metadata = {
  applicationName: "Just Dashboard",
  appleWebApp: { capable: true, title: "Just Dashboard" },
  description: "Self-hosted server management",
  robots: { index: false, follow: false },
}

// The page is drawn edge to edge on a phone, so the safe-area insets are real
// numbers rather than always 0: the pane bar's `env(safe-area-inset-bottom)`
// and the `pb-safe` utilities keep a bottom layer clear of the home indicator,
// and the body keeps clear of the notch's sides (globals.css). The browser's
// own bar takes the page's ground (`--ground`: black on a phone, #0a0a0c on
// a desk) rather than its white default, and its form controls and scrollbars are the dark ones before
// any stylesheet arrives. `resizes-content` shrinks the layout above an open
// keyboard on Android, so a composer or the terminal's key strip at the foot
// of the `h-svh` shell stays in view while typing; iOS ignores it.
export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: breakpointQuery("sm", "below"), color: "#000000" },
    { media: breakpointQuery("sm"), color: "#0a0a0c" },
  ],
  colorScheme: "dark",
  interactiveWidget: "resizes-content",
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined
  // The server has no way to know which mode this browser chose, so it always
  // renders the default (dark) and the inline script below corrects the class
  // before the first paint. suppressHydrationWarning covers exactly that
  // divergence, which is confined to <html>.
  return (
    <html lang="en" className={`dark ${inter.variable}`} suppressHydrationWarning>
      <head>
        {/* Thumbnails use the editor's versioned file without loading the
            editor. Give it a separate name from the face it registers. */}
        <style nonce={nonce}>
          {`@font-face{font-family:"Excalidraw Virgil";src:url("${EXCALIDRAW_ASSETS}fonts/Virgil/Virgil-Regular.woff2") format("woff2");font-display:swap}`}
        </style>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeBootstrapScript() }} />
        {/* Every page below is a splash until the session is known, so the
            question is asked from here, while the JavaScript that will read
            the answer is still downloading (`AuthProvider` takes it). */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            // And with it, what the page at this address will ask for first.
            __html: `${sessionProbeScript(API_BASE)};${earlyReadsScript(API_BASE)}`,
          }}
        />
      </head>
      {/* What React waits at while the shell's JavaScript is still arriving.
          With nothing to wait at it renders the document, finds a part missing,
          and starts over at once: hundreds of empty passes on a slow line, on
          the phone's one core that has the JavaScript to read. It draws
          nothing, the splash is in the document. Around the body rather than
          in it, or the server sends a long page (sign-in) hidden, with a script
          to put it in place. */}
      <Suspense fallback={null}>
        <body className="antialiased">
          <AuthProvider>
            {children}
            {/* Position and surface are sonner's defaults — bottom right, one
              neutral popover for every type — lifted above the bottom stack
              (components/ui/sonner.tsx). `closeButton` is the one addition:
              a failure carries its reason underneath it and stays up until
              dismissed, which is too long to wait out. */}
            <Toaster closeButton />
          </AuthProvider>
        </body>
      </Suspense>
    </html>
  )
}
