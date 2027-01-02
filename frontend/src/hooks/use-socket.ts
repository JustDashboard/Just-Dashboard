"use client"

import { useEffect, useRef, useState } from "react"
import { useReadSession } from "@/hooks/use-auth"
import { answers } from "@/lib/answers"
import { wsUrl, type Query } from "@/lib/api"
import { awaitAfter } from "@/lib/remembered"

export type Envelope<T = unknown> = {
  type: string
  data?: T
  error?: string
  ts: number
}

type SocketOptions = {
  /**
   * Called for every decoded frame. Kept in a ref so a changing handler does not reconnect.
   * `remembered` is set for the one frame this tab had kept from the last time (`SNAPSHOTS`).
   */
  onMessage?: (envelope: Envelope, frame: { remembered: boolean }) => void
  onOpen?: () => void
  /**
   * Called whenever the socket closes. `byUs` is true when this hook closed
   * it itself (the page left, the path changed, React's development double
   * mount), which is no failure to answer.
   */
  onClose?: (close: { byUs: boolean }) => void
  enabled?: boolean
  /** The page has read the same another way since it opened, and stands on no remembered frame. */
  answered?: boolean
  /**
   * Query parameters appended to the endpoint. A factory is evaluated for
   * each reconnect, which lets resumable streams send their latest sequence
   * without reconnecting merely because that sequence advanced.
   */
  query?: Query | (() => Query)
}

/**
 * The streams that open by sending the whole of what they watch, and the frame that carries it.
 * A page opened again is handed that frame as it last came while the socket is still opening, the
 * way `usePoll` draws its last answer (`lib/answers.ts`). Never a frame of readings: a chart would
 * take an old sample for a new one.
 */
const SNAPSHOTS: Record<string, { type: string; reads: string }> = {
  "/docker/containers/stream": { type: "containers", reads: "/docker/containers/" },
}

export type SocketState = "connecting" | "open" | "closed" | "error"

/**
 * How long a socket must stay up before its open counts as recovery.
 *
 * Resetting the backoff on open alone meant an endpoint that accepts, reports
 * an error and closes was redialled every second for as long as the page was
 * open. Only a connection that held for a while proves the endpoint is back.
 */
const STABLE_OPEN_MS = 10_000
const MAX_RETRY_MS = 15_000

/**
 * Exponential backoff with "equal jitter": half the step fixed, half random.
 * Without the random half, every tab and every socket that lost the same
 * tunnel redialled in lockstep.
 */
export function retryDelay(attempt: number, random = Math.random()) {
  const step = Math.min(1000 * 2 ** (attempt - 1), MAX_RETRY_MS)
  return step / 2 + (step / 2) * random
}

const CLOSED = new Error("The live connection closed before it said anything")

/**
 * The page stands on a frame from `at`. A socket that closes without a new one has not answered,
 * and is dialled again (`dial`, for a reader who will not wait for that): until a frame comes,
 * nothing is decided on the old one.
 */
export function standOn(at: number, dial?: () => void) {
  let release = awaitAfter(at, undefined, dial)
  let over = false
  return {
    failed() {
      if (over) return
      release()
      release = awaitAfter(at, CLOSED, dial)
    },
    answered() {
      over = true
      release()
    },
  }
}

/**
 * Subscribes to one of the dashboard's push endpoints. Reconnects with
 * backoff, because these sockets ride a VPN tunnel that drops routinely and a
 * dead metrics graph is worse than a brief gap.
 */
export function useSocket(path: string, options: SocketOptions = {}) {
  const { enabled = true, answered = false } = options
  const session = useReadSession()
  const [liveState, setState] = useState<SocketState>("closed")
  // A disabled socket is closed by definition; reporting that from the
  // parameter rather than from state avoids a render just to say so.
  const state: SocketState = enabled ? liveState : "closed"
  // Handlers live in a ref so a caller passing a fresh closure each render
  // does not tear down and rebuild the socket. Syncing it in an effect keeps
  // render itself free of side effects.
  const handlers = useRef(options)
  useEffect(() => {
    handlers.current = options
  })
  const socketRef = useRef<WebSocket | null>(null)
  // Whether the page stands on the frame it was handed on opening.
  const standing = useRef<ReturnType<typeof standOn> | undefined>(undefined)

  const queryKey =
    typeof options.query === "function" ? "query-factory" : JSON.stringify(options.query ?? {})

  useEffect(() => {
    if (!enabled || session.aborted) return
    let attempt = 0
    let openedAt = 0
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const snapshot = queryKey === "{}" ? SNAPSHOTS[path] : undefined
    let mark = answers.mark()

    /** Keeps a snapshot, unless something was changed since the one before it: it may be older. */
    const keep = (text: string) => {
      standing.current?.answered()
      const kept = { text, size: text.length, reads: [snapshot!.reads] }
      answers.keep(`socket ${path}`, kept, mark)
      mark = answers.mark()
    }

    const connect = () => {
      if (session.aborted) return
      setState("connecting")
      const query = handlers.current.query
      const ws = new WebSocket(wsUrl(path, typeof query === "function" ? query() : query))
      ws.binaryType = "arraybuffer"
      socketRef.current = ws

      ws.onopen = () => {
        openedAt = Date.now()
        setState("open")
        handlers.current.onOpen?.()
      }
      ws.onmessage = (event) => {
        if (typeof event.data !== "string") return
        try {
          const envelope = JSON.parse(event.data) as Envelope
          if (envelope.type === snapshot?.type) keep(event.data)
          handlers.current.onMessage?.(envelope, { remembered: false })
        } catch {
          // A frame we cannot parse is not worth tearing the socket down for.
        }
      }
      ws.onerror = () => setState("error")
      ws.onclose = () => {
        socketRef.current = null
        standing.current?.failed()
        handlers.current.onClose?.({ byUs: false })
        setState("closed")
        if (openedAt > 0 && Date.now() - openedAt >= STABLE_OPEN_MS) attempt = 0
        openedAt = 0
        attempt += 1
        retryTimer = setTimeout(connect, retryDelay(attempt))
      }
    }

    const last = snapshot && answers.recall(`socket ${path}`)
    if (last?.text) {
      standing.current = standOn(last.at, () => {
        // One that is still opening is being asked already.
        if (socketRef.current) return
        clearTimeout(retryTimer)
        connect()
      })
      handlers.current.onMessage?.(JSON.parse(last.text) as Envelope, { remembered: true })
    }
    connect()
    // A stream can publish several frames before React unmounts the old workspace. Close it
    // immediately so a later frame cannot be remembered under the next session's mark.
    const close = () => {
      standing.current?.answered()
      if (retryTimer) clearTimeout(retryTimer)
      const ws = socketRef.current
      if (!ws) return
      // A new filter can open its stream before the old close handshake
      // finishes. Retire the old handlers and notify their own subscriber
      // now, so no late frame or close can change the replacement stream.
      socketRef.current = null
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null
      ws.close()
      setState("closed")
      handlers.current.onClose?.({ byUs: true })
    }
    session.addEventListener("abort", close, { once: true })
    return () => {
      session.removeEventListener("abort", close)
      close()
    }
  }, [path, enabled, queryKey, session])
  useEffect(() => {
    if (answered) standing.current?.answered()
  }, [answered])

  const send = (payload: unknown) => {
    const ws = socketRef.current
    if (ws?.readyState !== WebSocket.OPEN) return false
    ws.send(typeof payload === "string" ? payload : JSON.stringify(payload))
    return true
  }

  return { state, send }
}
