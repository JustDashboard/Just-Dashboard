"use client"

import { useEffect } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { Page, PageContext } from "@/components/page"
import { wholeScreen } from "@/components/shell/phone-tabs"
import { RENDER_FAILURE_TITLE, RenderDiagnostic, RenderRetry } from "@/components/standalone-state"
import { answers } from "@/lib/answers"

/**
 * The blast radius of a render error.
 *
 * Without this, one component reading a field that arrived as `null` takes the
 * entire dashboard to a blank white page — no nav, no way back, nothing on
 * screen to say what happened. That is exactly what a closed detail panel
 * fetching a list endpoint did: `data.services.map` on an array, one
 * TypeError, whole app gone.
 *
 * The underlying bug is fixed and the API no longer emits `null` where the
 * client expects a list. This is the floor under the next one: a route segment
 * that throws now loses that segment and keeps the shell, and says what broke
 * rather than showing nothing. Next's App Router mounts this automatically for
 * everything under `(dashboard)`.
 *
 * `reset()` re-renders the segment from scratch, which is genuinely the fix for
 * the common case — a transient bad payload that the next poll replaces. What the
 * tab remembers goes first: the payload may be in it, and drawn again it would
 * throw again before the new one could land (`lib/answers.ts`).
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  // A full-screen page can take its own way back down with it.
  const whole = wholeScreen(usePathname(), useSearchParams().get("tab"))
  useEffect(() => {
    // The browser console is the only place a stack trace survives; the panel
    // below deliberately shows the message rather than the trace, which is
    // noise to everyone but whoever is debugging it.
    console.error("dashboard render failed", error)
    answers.forget({ announce: false })
  }, [error])

  return (
    <Page>
      <PageContext
        title={RENDER_FAILURE_TITLE}
        shown
        back={whole && !whole.leave ? { href: "/", label: "Overview" } : undefined}
        className="hidden phone-screen:flex"
      />
      <RenderDiagnostic error={error} />
      <div className="flex">
        <RenderRetry reset={reset} />
      </div>
    </Page>
  )
}
