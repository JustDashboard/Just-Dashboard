"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { fetchResponse, get, put } from "@/lib/api"
import { mergePatchFrom } from "@/lib/merge-patch"
import { notify } from "@/lib/toast"
import { DEFAULT_DOCUMENT, boardLayout, decodeDocument, type MapDocument } from "@/lib/server-map"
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
 * out on a request the browser keeps alive, and once more should the browser
 * keep the page and show it again (back, forward), unless the save on its way
 * landed meanwhile. The browser refuses such a request over 64 KiB, so a part
 * larger than that goes as a merge patch of what changed since the last save
 * known to have landed.
 *
 * The databases map keeps its own arrangement in the same document, under
 * `boards.databases` (`boardLayout`), and every save sends only the canvas's
 * own part (`?board=`), which the server puts in the document as it stands:
 * two canvases open side by side never write back each other's part from what
 * they read when they opened. A canvas opened next in the same page reads the
 * document only after every save the one before it queued, and what it sent as
 * the page went, has landed, or it would draw (and then keep) the arrangement
 * from before them.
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
/** The most a request kept alive may carry: a browser refuses a larger one (the Fetch standard). */
const KEEPALIVE_LIMIT = 64 * 1024
/** The server map's part of the document is its top, written as `board=server`. */
const SERVER_BOARD = "server"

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
  // Gone, and not yet shown again: a save that fails meanwhile was cut off.
  const away = useRef(false)
  // This board's part as the server was last known to keep it: as read, or as
  // the last save that landed sent it; `null` until read. With every
  // arrangement sent since, which may or may not have landed (`unsure`, by
  // the order they were sent in), it is what the patch sent as the page goes
  // must turn into the arrangement waiting.
  const kept = useRef<{ part: unknown } | null>(null)
  const unsure = useRef<{ n: number; doc: MapDocument }[]>([])
  const sent = useRef(0)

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
        kept.current = { part: boardLayout(res?.layout ?? null, board) }
        setState({
          document: decodeDocument(boardLayout(res?.layout ?? null, board)),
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
    const trip = trips.current
    pending.current = null
    flying.current = doc
    const n = (sent.current += 1)
    unsure.current.push({ n, doc })
    setState((s) => ({ ...s, status: "saving" }))
    try {
      // Only this canvas's part: the server keeps every other as it stands.
      await put<MapLayoutResponse>(
        PATH,
        { layout: doc },
        { query: { board: board ?? SERVER_BOARD } },
      )
      // Sent after whatever was sent before it had been answered, so it is
      // what the server keeps now, short of what was sent as the page went
      // while it flew.
      kept.current = { part: doc }
      unsure.current = unsure.current.filter((one) => one.n > n)
      flying.current = null
      failed.current = false
      // Kept for the page coming back as it went (`leave`), and carried by this.
      if (pending.current === doc) pending.current = null
      // Every save carries the canvas's whole arrangement, so this one kept whatever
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
  }, [board])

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
      const request = goingRequest(doc, kept.current, unsure.current)
      // Too large even as a patch (more than 64 KiB changed since the last
      // save known to have landed), or never read: it waits for the page to
      // be shown again.
      if (!request) return
      sent.current += 1
      unsure.current.push({ n: sent.current, doc })
      // Sent at once on a request the browser keeps alive: the page may not be
      // there to wait for a save, nor for one already on its way, which can
      // then land after it. Whether it was kept is not heard.
      const answered = fetchResponse(
        PATH,
        {
          ...request,
          keepalive: true,
          credentials: "include",
          headers: { "Content-Type": "application/json" },
        },
        { board: board ?? SERVER_BOARD },
      ).then(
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
    // is the same arrangement again. Nothing is read first: what another
    // canvas arranged meanwhile is in a part this one never sends.
    const back = (e: PageTransitionEvent) => {
      if (!e.persisted) return
      away.current = false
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
  }, [flush, board])

  return { document, update, saved: state.said }
}

/** An arrangement as the server keeps it: JSON, without the members left `undefined`. */
const plain = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value))

const byteLength = (text: string) => new TextEncoder().encode(text).length

/**
 * What is sent as the page goes: this board's whole part when it fits a
 * request kept alive; else a merge patch that turns whichever of the
 * arrangements the server may hold (the last one known kept, and each sent
 * since) into the one waiting, when that fits; else nothing. A part never
 * read has no known base to patch.
 */
function goingRequest(
  doc: MapDocument,
  kept: { part: unknown } | null,
  unsure: readonly { doc: MapDocument }[],
): { method: "PUT" | "PATCH"; body: string } | null {
  const whole = JSON.stringify({ layout: doc })
  if (byteLength(whole) <= KEEPALIVE_LIMIT) return { method: "PUT", body: whole }
  if (!kept) return null
  const bases = [...new Set([kept.part, ...unsure.map((one) => one.doc)])].map(plain)
  const patch = mergePatchFrom(bases, plain(doc))
  // Every one of them is the arrangement waiting already.
  if (patch === undefined) return null
  const body = JSON.stringify({ patch })
  return byteLength(body) <= KEEPALIVE_LIMIT ? { method: "PATCH", body } : null
}
