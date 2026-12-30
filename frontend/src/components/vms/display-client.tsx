"use client"

import type RFB from "@novnc/novnc"
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { wsUrl } from "@/lib/api"

export type DisplayTarget = {
  path: string
  name: string
  targetToken: string
  active: boolean
}

type Connection =
  { phase: "connecting" | "password" | "connected" } | { phase: "disconnected"; reason: string }

// noVNC listens on its canvas, but releases held keys on a *window* blur.
// Switching dashboard tabs or using Escape to leave the canvas is a local
// blur. Release the same physical keys before disabling guest input.
function releaseOnBlur(canvas: HTMLCanvasElement) {
  const held = new Set<string>()
  const down = (event: KeyboardEvent) => {
    if (event.code) held.add(event.code)
  }
  const up = (event: KeyboardEvent) => held.delete(event.code)
  const release = () => {
    for (const code of held) canvas.dispatchEvent(new KeyboardEvent("keyup", { code }))
    held.clear()
  }
  canvas.addEventListener("keydown", down, true)
  canvas.addEventListener("keyup", up, true)
  canvas.addEventListener("blur", release)
  return () => {
    canvas.removeEventListener("keydown", down, true)
    canvas.removeEventListener("keyup", up, true)
    canvas.removeEventListener("blur", release)
    held.clear()
  }
}

export function useDisplayClient(
  { path, name, targetToken, active }: DisplayTarget,
  fit: boolean,
  viewOnly: boolean,
  instructions: string,
) {
  const host = useRef<HTMLDivElement>(null)
  const client = useRef<RFB | null>(null)
  const authenticate = useRef<((password: string) => void) | null>(null)
  const [state, setState] = useState<Connection>({ phase: "connecting" })

  const applyControls = useEffectEvent((session: RFB) => {
    const blocked = !active || document.hidden || viewOnly
    if (blocked) session.blur()
    if (session.viewOnly !== blocked) session.viewOnly = blocked
    session.focusOnClick = !blocked
    if (session.scaleViewport !== fit) session.scaleViewport = fit
  })

  // Keep the socket across dashboard tabs. A hidden or view-only screen
  // must not accept input, and revealing the tab never claims focus.
  useLayoutEffect(() => {
    const sync = () => {
      if (client.current) applyControls(client.current)
    }
    sync()
    document.addEventListener("visibilitychange", sync)
    return () => document.removeEventListener("visibilitychange", sync)
  }, [active, fit, viewOnly])

  useEffect(() => {
    const container = host.current
    if (!container) return
    let disposed = false
    let session: RFB | undefined
    let unbind: (() => void) | undefined
    let handshake: { password?: string } | undefined
    let timeout: number
    let asked = false

    const clearPassword = () => {
      if (handshake) delete handshake.password
      handshake = undefined
    }
    const close = (reason?: string, remoteClosed = false) => {
      if (disposed) return
      disposed = true
      window.clearTimeout(timeout)
      clearPassword()
      authenticate.current = null
      client.current = null
      unbind?.()
      if (!remoteClosed) session?.disconnect()
      if (reason) setState({ phase: "disconnected", reason })
    }
    const limit = (milliseconds: number) => {
      window.clearTimeout(timeout)
      timeout = window.setTimeout(
        () => close("The display did not finish connecting in time."),
        milliseconds,
      )
    }

    async function connect(target: HTMLDivElement) {
      if (!window.isSecureContext) {
        close("Open the dashboard over HTTPS or on localhost to use the display.")
        return
      }
      const { default: Client } = await import("@novnc/novnc")
      if (disposed) return
      const rfb = new Client(target, wsUrl(path, { targetToken }), {
        shared: true,
        wsProtocols: ["binary"],
      })
      session = rfb
      rfb.resizeSession = false
      rfb.scaleViewport = true
      rfb.showDotCursor = true
      rfb.background = "var(--background)"
      rfb.viewOnly = true
      rfb.focusOnClick = false
      const canvas = target.querySelector("canvas")
      if (canvas) {
        canvas.setAttribute("role", "application")
        canvas.setAttribute("aria-label", `Display of ${name}`)
        canvas.setAttribute("aria-describedby", instructions)
        unbind = releaseOnBlur(canvas)
      }
      const unsupported = () => close("This display requires an unsupported VNC sign-in method.")
      // Never approve a server certificate on the operator's behalf or
      // collect usernames, repeater targets or other credential types.
      rfb.addEventListener("serververification", unsupported)
      rfb.addEventListener("credentialsrequired", ({ detail }) => {
        if (disposed) return
        if (asked || detail.types.length !== 1 || detail.types[0] !== "password")
          return unsupported()
        asked = true
        limit(120_000)
        setState({ phase: "password" })
        authenticate.current = (password) => {
          authenticate.current = null
          limit(30_000)
          setState({ phase: "connecting" })
          handshake = { password }
          try {
            rfb.sendCredentials(handshake)
            // noVNC 1.7 resumes the password challenge on a zero-delay
            // timer and keeps the submitted object. Clear it on the next
            // turn after that timer, including if the server never replies.
            window.setTimeout(clearPassword, 0)
          } catch {
            close("The guest could not accept the VNC password.")
          }
        }
      })
      rfb.addEventListener("securityfailure", () =>
        close("The guest rejected the VNC sign-in. Check the display password."),
      )
      rfb.addEventListener("connect", () => {
        if (disposed) return
        window.clearTimeout(timeout)
        clearPassword()
        authenticate.current = null
        client.current = rfb
        applyControls(rfb)
        setState({ phase: "connected" })
      })
      rfb.addEventListener("disconnect", () =>
        close("Check that the machine is running and your account can access its display.", true),
      )
    }
    limit(30_000)
    void connect(container).catch(() => close("Could not open the guest display."))
    return () => close()
  }, [instructions, name, path, targetToken])

  return { host, client, authenticate, state }
}
