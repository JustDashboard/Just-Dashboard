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
 * change still waiting, or on its way, when the page goes is sent on the way
 * out on a request the browser keeps alive (unless the document was never
 * read, or not read again since the page last came back), and once more
 * should the browser keep the page and show it again (back, forward), unless
 * the save on its way landed meanwhile.
 *
 * The databases map keeps its own arrangement in the same document, under
 * `boards.databases` (`composeLayout`): each canvas writes the whole document
 * with only its own part changed. So a canvas opened next in the same page
 * reads it only after every save the one before it queued, and what it sent
 * as the page went, has landed, or it would put back what those had moved.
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
 * How long what is sent next waits for the request sent as the page went,
 * should it never be answered.
 */
const LEFT_FOR = 10_000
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
  // How many changes the reader has made: a save that failed is kept to be
  // sent again only if none was made since, which carries it.
  const revision = useRef(0)
  // How many times the page has gone: a save that fails as it goes was cut
  // off with it, and is sent again when the page comes back, without a word.
  // Counted whether or not anything was sent as it went.
  const trips = useRef(0)
  // Shown again after going: what the document holds besides this board may
  // have been changed meanwhile, so it is read again before anything is
  // written. `shows` tells a read from before a later return from one after.
  const stale = useRef(false)
  const shows = useRef(0)
  // Gone, and not yet shown again: a save that fails meanwhile was cut off.
  const away = useRef(false)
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

  /** The document read again; still stale if it fails, or if the page went and came back meanwhile. */
  const readAgain = useCallback(async () => {
    const seen = shows.current
    whole.current = (await get<MapLayoutResponse>(PATH))?.layout ?? null
    if (shows.current === seen) stale.current = false
  }, [])

  const send = useCallback(async () => {
    const doc = pending.current
    if (!doc) return
    const at = revision.current
    const trip = trips.current
    pending.current = null
    flying.current = doc
    setState((s) => ({ ...s, status: "saving" }))
    try {
      // Never read — the first read failed — or read before the page went
      // and came back: read it now, so the other canvases' arrangements are
      // kept rather than written over.
      while (whole.current === undefined || stale.current) await readAgain()
      const layout = composeLayout(whole.current, board, doc)
      await put<MapLayoutResponse>(PATH, { layout })
      whole.current = layout
      flying.current = null
      failed.current = false
      // Kept for the page coming back as it went (`leave`), and carried by this.
      if (pending.current === doc) pending.current = null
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
      // Still to be kept: sent with the next change, as the page goes, when
      // the canvas is left, or when the page is shown again. A change made
      // since carries it, and this older one must not be sent after that.
      if (revision.current === at) pending.current ??= doc
      // Cut off by the page going, or failing while it is away: no failure,
      // and sent again when it comes back (`back`), not before.
      if (away.current || trips.current !== trip) return
      setState((s) => ({ ...s, status: "failed", said: s.said === "saving" ? "failed" : s.said }))
      if (!failed.current) notify.error("The map's layout could not be saved", err)
      failed.current = true
    }
  }, [board, readAgain])

  const flush = useCallback(() => {
    // Whatever became of the one before, this one is sent.
    const run = sending.current.then(send, send).catch(() => undefined)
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
    // Away, what waits is sent when the page is shown again (`back`).
    if (!document || status !== "unsaved" || !pending.current || away.current) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), SAVE_DELAY)
  }, [document, status, flush])

  useEffect(() => {
    const leave = () => {
      clearTimeout(timer.current)
      trips.current += 1
      away.current = true
      const doc = pending.current ?? flying.current
      if (!doc) return
      // Whether or not it is sent now, the change stays waiting, for a page
      // the browser keeps and shows again to send once more (`back`); a save
      // on its way that lands meanwhile clears it.
      pending.current = doc
      // Unread, the rest of the document is not known, and this would erase
      // it; read before the page last went and came back, it may be out of
      // date, and this would put back what another canvas arranged meanwhile.
      if (whole.current === undefined || stale.current) return
      // Sent at once on a request the browser keeps alive: the page may not be
      // there to wait for a save, nor for one already on its way, which can
      // then land after it. Whether it was kept is not heard.
      const answered = fetchResponse(PATH, {
        method: "PUT",
        keepalive: true,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ layout: composeLayout(whole.current, board, doc) }),
      }).then(
        () => undefined,
        () => undefined,
      )
      // What the page sends next goes after it, and a canvas opened next reads
      // after that, so this request, if late, does not land over a newer
      // arrangement — unless it is later than `LEFT_FOR`.
      const left = Promise.race([answered, new Promise<void>((done) => setTimeout(done, LEFT_FOR))])
      sending.current = sending.current.then(() => left)
      saving = sending.current
    }
    // Shown again (back, forward): what was waiting as it went is sent once
    // more, after the request sent then, whatever became of that one. Kept, it
    // is the same arrangement again.
    const back = (e: PageTransitionEvent) => {
      if (!e.persisted) return
      away.current = false
      shows.current += 1
      stale.current = true
      // Read again once the request sent as it went is answered, so the page
      // is not long without a document it can write; then what was waiting.
      const read = sending.current.then(() => readAgain().catch(() => undefined))
      sending.current = read
      saving = read
      if (pending.current) void flush()
    }
    window.addEventListener("pagehide", leave)
    window.addEventListener("pageshow", back)
    return () => {
      window.removeEventListener("pagehide", leave)
      window.removeEventListener("pageshow", back)
      clearTimeout(timer.current)
      if (pending.current) void flush()
    }
  }, [flush, board, readAgain])

  return { document, update, saved: state.said }
}
