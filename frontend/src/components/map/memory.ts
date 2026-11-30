"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { fetchResponse, get, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import {
  DEFAULT_DOCUMENT,
  boardLayout,
  composeLayout,
  decodeDocument,
  type MapDocument,
} from "@/lib/server-map"
import type { MapLayoutResponse } from "@/lib/types"

/**
 * Where the map's arrangement is kept: on the server, against the account.
 *
 * The ER diagram's arrangement is the connection's and shared, because a
 * schema has one shape everybody learns. A server map is somebody's own
 * desk — one operator keeps Jobs folded and their three projects pulled out
 * beside the server, another wants every container — so each account keeps
 * its own, on every browser it signs in from, and no role is too small to
 * keep one: arranging your view of the server changes nothing on it.
 *
 * Saving is debounced, one save at a time; the canvas says when the reader's
 * own change is kept (`SaveState`), and a failure says so in a toast too. A
 * change still waiting when the page goes is sent on the way out on a request
 * the browser keeps alive.
 *
 * The databases map keeps its own arrangement in the same document, under
 * `boards.databases` (`composeLayout`): each canvas writes the whole document
 * with only its own part changed. So a page reads it only after the save the
 * page before it sent on its way out has landed, or it would put back what
 * that save had just moved.
 */
type MemoryStatus = "loading" | "unread" | "saved" | "saving" | "unsaved" | "failed"

/**
 * What the canvas says of the reader's last change to the arrangement: on its
 * way, kept (for a moment after it lands), or not kept. Nothing before the
 * reader moves, sizes or colours something, and nothing for a slide of the
 * canvas, which is kept too but is not something the reader made.
 */
export type SaveState = "saving" | "saved" | "failed" | null

/** How long "Saved" stays after a save lands. */
const SAVED_FOR = 2400

const SAVE_DELAY = 900
/**
 * How long what is sent next waits for the answer to the save sent as the page
 * went, should that answer never come.
 */
const UNHEARD_AFTER = 10_000
const PATH = "/map/layout"

/** The save on its way, which the next canvas to open reads after. */
let saving: Promise<unknown> = Promise.resolve()

/** `board` names a canvas other than the server map's: `"databases"`. */
export function useMapMemory(board?: string) {
  const [state, setState] = useState<{
    document: MapDocument | null
    status: MemoryStatus
    /**
     * What the canvas says of the reader's last move, size or look: kept
     * apart from `status`, which a slide of the canvas changes too, so a slide
     * neither says "Saving" nor cuts a "Saved" short.
     */
    said: SaveState
  }>({ document: null, status: "loading", said: null })
  const pending = useRef<MapDocument | null>(null)
  const flying = useRef<MapDocument | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const failed = useRef(false)
  // How many changes the reader has made: a save sent as the page went is
  // sent again on its return only if none was made since, or it would put an
  // older arrangement back over a newer one.
  const revision = useRef(0)
  // The save sent as the page went, until its answer is heard and acted on.
  const leaving = useRef<{ doc: MapDocument; revision: number } | null>(null)
  // The last document the server is known to hold from a save sent as the
  // page went: a save of the same one still on its way that then fails did
  // not lose it.
  const kept = useRef<MapDocument | null>(null)
  // The whole document as last read or written, which a save changes only
  // this board's part of; `undefined` until it has been read.
  const whole = useRef<unknown>(undefined)

  useEffect(() => {
    let cancelled = false
    saving
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => get<MapLayoutResponse>(PATH))
      .then((res) => {
        if (cancelled) return
        whole.current = res?.layout ?? null
        setState({
          document: decodeDocument(boardLayout(whole.current, board)),
          status: "saved",
          said: null,
        })
      })
      .catch(() => {
        // A map that cannot read its arrangement still draws: laid out fresh,
        // and the first change tries to save again.
        if (!cancelled) setState({ document: DEFAULT_DOCUMENT, status: "unread", said: null })
      })
    return () => {
      cancelled = true
    }
  }, [board])

  // The save before, which the next waits for: a change made while one flies
  // is sent once it has landed, so an older arrangement never lands after a
  // newer one, and "Saved" is not said while a newer one is still on its way.
  const sending = useRef<Promise<void>>(Promise.resolve())

  const send = useCallback(async () => {
    const doc = pending.current
    if (!doc) return
    const at = revision.current
    pending.current = null
    flying.current = doc
    setState((s) => ({ ...s, status: "saving" }))
    try {
      // Never read — the first read failed: read it now, so the other
      // canvases' arrangements are kept rather than written over.
      if (whole.current === undefined) {
        whole.current = (await get<MapLayoutResponse>(PATH))?.layout ?? null
      }
      const layout = composeLayout(whole.current, board, doc)
      await put<MapLayoutResponse>(PATH, { layout })
      whole.current = layout
      flying.current = null
      failed.current = false
      // Every save carries the whole arrangement, so this one kept whatever
      // was waiting or had failed before it. A change made while it flew is
      // still on its way: "Saving" stays until the save carrying that lands.
      const done = !pending.current
      setState((s) => ({
        ...s,
        status: done ? "saved" : "unsaved",
        said: s.said === "saving" || s.said === "failed" ? (done ? "saved" : "saving") : s.said,
      }))
    } catch (err) {
      flying.current = null
      // Kept already, by the save sent as the page went: nothing was lost.
      if (kept.current === doc) {
        failed.current = false
        const waiting = Boolean(pending.current)
        setState((s) => ({
          ...s,
          status: waiting ? "unsaved" : "saved",
          said:
            s.said === "saving" || s.said === "failed" ? (waiting ? "saving" : "saved") : s.said,
        }))
        return
      }
      // Still to be kept: carried by the next change, or sent as the page goes.
      // A newer change, or the save sent as the page went, already carries it,
      // and this older one must not be sent after that.
      if (revision.current === at && !leaving.current) pending.current ??= doc
      setState((s) => ({ ...s, status: "failed", said: s.said === "saving" ? "failed" : s.said }))
      if (!failed.current) notify.error("The map's layout could not be saved", err)
      failed.current = true
    }
  }, [board])

  const flush = useCallback(() => {
    const run = sending.current.then(send)
    sending.current = run
    // The next canvas to open reads after every save this one has queued.
    saving = run
    return run
  }, [send])

  const update = useCallback((next: Partial<MapDocument> | ((doc: MapDocument) => MapDocument)) => {
    setState((s) => {
      const base = s.document ?? DEFAULT_DOCUMENT
      const resolved = typeof next === "function" ? next(base) : { ...base, ...next }
      // A change that changed nothing (a box let go of where it stood) is not
      // a change: nothing is sent, and nothing is said.
      if (resolved === base) return s
      pending.current = resolved
      revision.current += 1
      // A slide of the canvas is kept without a word; a move, a size or a look is said.
      const arranged =
        resolved.positions !== base.positions ||
        resolved.frames !== base.frames ||
        resolved.sections !== base.sections
      return { ...s, document: resolved, status: "unsaved", said: arranged ? "saving" : s.said }
    })
  }, [])

  // "Saved" stays a moment once it is said, and only then: a slide's save
  // landing while it is said neither cuts it short nor keeps it longer.
  const said = state.said
  useEffect(() => {
    if (said !== "saved") return
    const t = setTimeout(
      () => setState((s) => (s.said === "saved" ? { ...s, said: null } : s)),
      SAVED_FOR,
    )
    return () => clearTimeout(t)
  }, [said])

  // The debounce follows the document rather than being started inside the
  // state update: an updater may run twice.
  const document = state.document
  const status = state.status
  useEffect(() => {
    if (!document || status !== "unsaved" || !pending.current) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), SAVE_DELAY)
  }, [document, status, flush])

  useEffect(() => {
    // Sent again, if nothing was changed since: a newer change has its own
    // save, which this older one must not land after.
    const again = (left: { doc: MapDocument; revision: number }) => {
      if (revision.current !== left.revision) return
      pending.current = left.doc
      void flush()
    }
    const leave = () => {
      clearTimeout(timer.current)
      const doc = pending.current ?? flying.current
      // Unread, the rest of the document is not known, and this would erase it.
      if (!doc || whole.current === undefined) return
      pending.current = null
      const left = { doc, revision: revision.current }
      leaving.current = left
      // Sent at once, not after a save already on its way: the page may not
      // be there to wait, though that older save can then land after it. Its
      // answer is heard only if the page is kept and shown again (back,
      // forward): kept, it says so; refused, it is sent again (`again`).
      const answer = fetchResponse(PATH, {
        method: "PUT",
        keepalive: true,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ layout: composeLayout(whole.current, board, doc) }),
      })
      // On a page shown again, what it sends next goes after this answer, and
      // a canvas opened next reads after it: a late answer never lands over a
      // newer arrangement.
      const heard = Promise.race([
        answer.then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((done) => setTimeout(done, UNHEARD_AFTER)),
      ])
      sending.current = sending.current.then(() => heard)
      saving = heard
      void answer
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          kept.current = doc
          // A save of the same arrangement that failed on its way lost nothing.
          if (pending.current === doc) pending.current = null
          if (leaving.current !== left) return
          leaving.current = null
          failed.current = false
          // A newer save waiting or on its way says its own word.
          if (pending.current || flying.current) return
          setState((s) => ({
            ...s,
            status: "saved",
            said: s.said === "saving" || s.said === "failed" ? "saved" : s.said,
          }))
        })
        .catch(() => {
          if (leaving.current !== left) return
          leaving.current = null
          again(left)
        })
    }
    // Shown again with the answer to the save sent as it went still to come,
    // it waits for that answer (`leave`): sent again now, an answer merely late
    // would have it written twice, over whatever another tab or device
    // arranged meanwhile.
    const back = (e: PageTransitionEvent) => {
      if (e.persisted && !leaving.current && pending.current) void flush()
    }
    window.addEventListener("pagehide", leave)
    window.addEventListener("pageshow", back)
    return () => {
      window.removeEventListener("pagehide", leave)
      window.removeEventListener("pageshow", back)
      clearTimeout(timer.current)
      if (pending.current) void flush()
    }
  }, [flush, board])

  return { document, update, saved: state.said }
}
