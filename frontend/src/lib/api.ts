/**
 * Typed client for the dashboard API.
 *
 * Requests here use:
 *  - `credentials: "include"` so the HttpOnly session cookie travels; the
 *    token is never readable from JS, which is the point of it.
 *  - `X-JD-CSRF` on every mutation, which makes a forged browser request need
 *    a CORS preflight the server will not authorise.
 *  - `X-Confirm` for project, database, Docker stack and Git checkout
 *    deletion, and for an uninstall that wipes. These handlers enforce the
 *    phrase on the server and return the expected phrase in the error body.
 */

import { answers, changing, type Receipt } from "@/lib/answers"
import { retryAfterMs } from "@/lib/backoff"
import type { EarlyRead } from "@/lib/early-reads"
import { writes } from "@/lib/in-turn"
import { networkPendingHeaders } from "@/lib/network/pending"
import { answerFromMemory, isRecalling } from "@/lib/recall"
import {
  createFlights,
  noteAllowance,
  readerOf,
  sameAsBefore,
  type Reader,
} from "@/lib/shared-reads"

export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "/api/v1"

/** Headers required on browser mutations, including multipart uploads. */
export function mutationHeaders(): Record<string, string> {
  return { "X-JD-CSRF": "1" }
}

export type ApiErrorBody = {
  error: {
    code: string
    message: string
    phrase?: string
    /**
     * What was being attempted, to what, and why it did not work. All
     * optional: a route that says nothing beyond a message still works, and a
     * component that reads only `message` is unaffected.
     */
    resource?: string
    operation?: string
    reason?: string
    /** The subsystem's own error, for the expandable details. Never the headline. */
    raw?: string
    retryable?: boolean
    /**
     * The field a validation refusal is about, as a dotted path into the
     * request body (`runtime.internalPort`, `checks.2.config.path`), so a
     * form can attach the message to the control that caused it.
     */
    field?: string
    /**
     * On a 5xx: the id of the request that failed, which is also the
     * `X-Request-Id` header and on the server's log line that has the cause.
     */
    requestId?: string
  }
}

/**
 * The sentence to show a person when a request fails.
 *
 * `String(err)` on an Error yields "ApiError: path is outside the permitted
 * roots" — the class name is a detail of how this client is written, and it
 * appeared verbatim in toasts and inline error text. Anything that is not an
 * Error is stringified, because a rejected promise can carry anything.
 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * An answer held to the one field the page cannot do without. A server that
 * answers a route with something else — an older backend, a proxy's page —
 * is a failed read with a sentence, not a page that throws half-way through
 * drawing it.
 */
export function shaped<T>(value: unknown, field: string, what: string): T {
  if (typeof value === "object" && value !== null && field in value) return value as T
  throw new Error(`The server's answer for ${what} could not be read.`)
}

export class ApiError extends Error {
  code: string
  status: number
  /**
   * The phrase the server wants echoed back in X-Confirm.
   *
   * It arrives as its own field. It used to be recovered by matching the first
   * quoted run in the human-readable message, which truncated phrases with
   * embedded double quotes and left the dialog impossible to complete.
   */
  confirmPhrase?: string

  /**
   * The structured half of the error.
   *
   * "Something went wrong" is what a client shows when the server sent it a
   * sentence and nothing else. These are what let it show the sentence a
   * person would have written: which resource, which operation, the likely
   * reason, and — behind a disclosure rather than in the headline — exactly
   * what the subsystem underneath said.
   */
  resource?: string
  operation?: string
  reason?: string
  raw?: string
  retryable?: boolean
  field?: string
  /** The failed request's id on a 5xx, to quote to whoever reads the server's log. */
  requestId?: string
  /**
   * The whole parsed body, for a route that answers a refusal with more than
   * the error: a start the config test turned down carries the test beside it.
   */
  body?: unknown
  /**
   * How long the answer's `Retry-After` asked the caller to wait, in
   * milliseconds: the limiter's 429 says thirty seconds. A poll and the
   * session probe wait that long rather than ask again at their own pace.
   */
  retryAfterMs?: number

  constructor(
    status: number,
    code: string,
    message: string,
    phrase?: string,
    detail?: Partial<
      Pick<
        ApiError,
        | "resource"
        | "operation"
        | "reason"
        | "raw"
        | "retryable"
        | "field"
        | "requestId"
        | "body"
        | "retryAfterMs"
      >
    >,
  ) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.confirmPhrase = phrase
    Object.assign(this, detail)
  }

  get needsConfirmation() {
    return this.code === "confirmation_required" || this.code === "confirmation_mismatch"
  }

  get isAuthProblem() {
    return (
      this.status === 401 ||
      this.code === "account_disabled" ||
      this.code === "password_change_required"
    )
  }

  get needsTotp() {
    return this.code === "totp_required" || this.code === "totp_enrollment_required"
  }
}

/**
 * The array index a validation refusal names, when `ApiError.field` points
 * into `arrayName` — `checks[2]` or `checks.2`, with or without a deeper
 * suffix — so a settings form can mark the refused row rather than toast.
 */
export function refusedIndex(field: string | undefined, arrayName: string) {
  if (!field) return undefined
  const match = new RegExp(`^${arrayName}(?:\\[(\\d+)\\]|\\.(\\d+))`).exec(field)
  if (!match) return undefined
  return Number(match[1] ?? match[2])
}

/**
 * One query parameter's value. An array is a repeated parameter — `f=a&f=b`,
 * the log routes' field predicates — which a record of scalars could not say
 * without the caller joining and the server splitting on a character that
 * might be inside a value (an IPv6 address is all colons).
 */
export type QueryValue = string | number | boolean | null | undefined | readonly string[]

export type Query = Record<string, QueryValue>

type RequestOptions = {
  method?: string
  body?: unknown
  /** Echoed in X-Confirm to satisfy a typed-confirmation endpoint. */
  confirm?: string
  signal?: AbortSignal
  query?: Query
  /** An operation whose recovery contract requires the existing reconnect protocol. */
  networkApply?: "pending"
}

function buildUrl(path: string, query?: RequestOptions["query"]) {
  return `${API_BASE}${addressOf(path, query)}`
}

/** A read's path with its query: what names it among the answers a tab keeps (`lib/answers.ts`). */
export function addressOf(path: string, query?: RequestOptions["query"]) {
  if (!query) return path
  const params = new URLSearchParams()
  // undefined and null mean "no opinion" and are dropped; "" is a value the
  // caller chose and is sent. Dropping it too meant a filter that means
  // "empty" could never be expressed, and the omission looked identical to
  // never having set the parameter.
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value as readonly string[]) params.append(key, item)
    } else if (value !== undefined && value !== null) {
      params.set(key, String(value))
    }
  }
  const qs = params.toString()
  return qs ? `${path}?${qs}` : path
}

/** The reads of this tab on their way, for a second reader of the same address to join. */
const flights = createFlights(async (path, query: Query | undefined, signal) => {
  // Asked again with the name the server gave its last answer, one that has not changed is said
  // to be so (304) and not sent once more. It is still asked, checked and read as ever.
  const address = addressOf(path, query)
  const last = answers.tagged(address)
  const res = await sendResponse(path, { signal }, query, last?.tag)
  return last && res.status === 304 ? last : arrivalOf(res, address)
})

// A document's 429 can land before its reader exists. Keep the deadline for that session's GET
// even then, so mounting the page cannot turn a refusal into an immediate second request.
type EarlyLimit = { until: number; short: boolean; error: ApiError }
const earlyLimits = new Map<string, EarlyLimit>()
answers.onDropped((_, session) => {
  if (session) earlyLimits.clear()
})

/** Only the successful session probe that left with these reads may give them to the page. */
export function adoptEarlyReads(reads: EarlyRead[]) {
  const session = answers.session()
  for (const [address, started] of reads)
    flights.adopt(
      address,
      started.then(async ([res, at]) => {
        session.throwIfAborted()
        heed(res)
        if (res.status === 429) {
          // A broken error body does not cancel the wait the headers already gave us.
          const header = res.headers.get("Retry-After")
          const body = await res.text().catch(() => "")
          session.throwIfAborted()
          const error = errorFromResponse(res.status, body, address, header)
          const wait = retryAfterMs(header, at)
          if (wait)
            earlyLimits.set(address, {
              until: at + wait,
              short: rateLimitWait(res) !== undefined,
              error,
            })
          throw error
        }
        if (!res.ok) throw await responseError(res, address)
        return { answer: await arrivalOf(res, address), at }
      }),
    )
}

export function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const read = (options.method ?? "GET").toUpperCase() === "GET" && options.body === undefined
  // Asked what it answered last, not to ask: nothing is sent (`lib/recall.ts`).
  if (isRecalling(options.signal))
    return answerFromMemory<T>(read ? addressOf(path, options.query) : undefined)
  // A poll's read is shared with whoever asks the same thing at the same time, and remembered.
  const reader = read ? readerOf(options.signal) : undefined
  if (reader) return pollRead<T>(path, options.query, options.signal!, reader)
  return direct(path, options, options.query, () => request<T>(path, options))
}

/** A one-off GET goes to the server itself, but a refusal still retires a remembered answer. */
function direct<T>(
  path: string,
  options: Pick<RequestInit, "signal" | "method">,
  query: Query | undefined,
  send: () => Promise<T>,
): Promise<T> {
  // The workspace editor reads its list from the session. A later recheck
  // must be able to invalidate that list without retaining a session body.
  if ((options.method ?? "GET").toUpperCase() !== "GET") return send()
  if (path.startsWith("/auth/") && path !== "/auth/session") return send()
  return flights.single(addressOf(path, query), options.signal, send)
}

async function pollRead<T>(
  path: string,
  query: Query | undefined,
  signal: AbortSignal,
  reader: Reader,
): Promise<T> {
  const address = addressOf(path, query)
  // A page that has just opened takes an answer that has only just landed, which is how what was
  // read as its link was pressed reaches it (`lib/read-ahead.ts`).
  const landed = reader.since === undefined ? answers.fresh(address) : undefined
  if (landed?.text !== undefined) {
    reader.at = Math.min(reader.at ?? landed.at, landed.at)
    return readBy<T>(reader, address, { text: landed.text })
  }
  const arrival = await flights.join(address, path, query, signal, reader)
  return readBy<T>(reader, address, arrival)
}

function readBy<T>(reader: Reader, address: string, arrival: Arrival): T {
  reader.size += arrival.text.length
  if (reader.receipts) {
    const receipt = arrival.receipt ?? answers.receipt(address, arrival.text)
    if (receipt) reader.receipts.push(receipt)
  }
  return sameAsBefore(reader, address, arrival.text, () => {
    // The first reader takes the copy parsed for validation. Each further reader gets its own.
    if (arrival.parsed === undefined) return parse<T>(arrival)
    const value = arrival.parsed
    arrival.parsed = undefined
    return value as T
  })
}

async function request<T>(path: string, options: RequestOptions): Promise<T> {
  const headers: Record<string, string> = {}
  const method = options.method ?? "GET"
  if (!["GET", "HEAD", "OPTIONS", "TRACE"].includes(method.toUpperCase())) {
    Object.assign(headers, mutationHeaders(), networkPendingHeaders(path, method))
    if (options.networkApply) headers["X-JD-Network-Apply"] = options.networkApply
  }
  if (options.body !== undefined) headers["Content-Type"] = "application/json"
  if (options.confirm) {
    headers["X-Confirm"] = encodeURIComponent(options.confirm)
    headers["X-Confirm-Encoding"] = "uri"
  }

  const res = await sendResponse(
    path,
    {
      method,
      headers,
      credentials: "include",
      signal: options.signal,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    options.query,
  )

  return readResponse<T>(res, path)
}

/**
 * Read a refused response once, preserving the API's details and session recovery.
 * Successful binary and streaming responses never pass through this reader.
 */
export async function responseError(res: Response, path: string): Promise<ApiError> {
  if (res.status === 304)
    return new ApiError(304, "bad_response", UNREADABLE_ANSWER, undefined, { retryable: true })
  return errorFromResponse(res.status, await res.text(), path, res.headers.get("Retry-After"))
}

/**
 * What a session opened through Just Hub is told on a route that makes or changes a credential, a
 * link or the dashboard's own settings (hub-link-protocol §9.9, `403 hub_session_not_allowed`): the
 * way to do it, first, rather than the server's lower-case explanation.
 */
export const HUB_SESSION_REFUSED =
  "Sign in on this server itself to do this. A session opened through Just Hub cannot create or change credentials, links or this dashboard's own settings."

/**
 * What a refusal is called that came without the API's own error: whatever stands in front of the
 * server wrote it, and its body is a page or a bare "Bad Gateway". That is nobody's sentence to
 * this reader, so the body is never shown, in a notice, a toast or a dialog.
 */
export function unexplained(status: number): string {
  const said = `(status ${status})`
  // 520 to 527 are a CDN's own ways of saying the same.
  if ([502, 503, 504].includes(status) || (status >= 520 && status <= 527))
    return `The server did not answer ${said}.`
  if (status === 413) return `That is larger than the server takes ${said}.`
  return status >= 500
    ? `The server failed without saying why ${said}.`
    : `The server refused without saying why ${said}.`
}

/** XHR upload readers share the same error and recovery contract as fetch. */
export function errorFromResponse(
  status: number,
  text: string,
  path: string,
  retryAfter?: string | null,
): ApiError {
  let parsed: ApiErrorBody | undefined
  try {
    parsed = text ? JSON.parse(text) : undefined
  } catch {
    // A proxy's own page or a line of text; only recognized API codes trigger recovery.
  }
  const body = parsed?.error
  // A 500 hides its cause on purpose ("internal error"), which leaves the
  // reader nothing to report. The id is what the log line with the cause is
  // filed under, so it is said wherever the message is.
  const message =
    body?.code === "internal" && body.requestId
      ? `${body.message} (request ${body.requestId})`
      : body?.message
  if (typeof window !== "undefined") {
    if (body?.code === "password_change_required") {
      window.dispatchEvent(new Event("jd:password-change-required"))
    }
    if (
      !path.startsWith("/auth/") &&
      ((status === 401 &&
        ["unauthorized", "totp_required", "totp_enrollment_required"].includes(body?.code ?? "")) ||
        body?.code === "account_disabled")
    ) {
      window.dispatchEvent(new Event("jd:authentication-lost"))
    }
  }
  return new ApiError(
    status,
    body?.code ?? "unknown",
    body?.code === "hub_session_not_allowed" ? HUB_SESSION_REFUSED : message || unexplained(status),
    body?.phrase,
    {
      resource: body?.resource,
      operation: body?.operation,
      reason: body?.reason,
      raw: body?.raw,
      retryable: body?.retryable,
      field: body?.field,
      requestId: body?.requestId,
      body: parsed,
      retryAfterMs: retryAfterMs(retryAfter),
    },
  )
}

/** The longest Retry-After a read waits out by itself, in seconds. */
const RATE_LIMIT_WAIT_MAX = 5

/** The milliseconds a rate limit asked for: a 429 whose Retry-After is short enough to wait out. */
function rateLimitWait(res: Response): number | undefined {
  if (res.status !== 429) return undefined
  const seconds = Number(res.headers.get("Retry-After") ?? "")
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > RATE_LIMIT_WAIT_MAX) return undefined
  return seconds * 1000
}

/** Waits, or stops waiting when the request is aborted (the fetch that follows then rejects). */
function pause(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener("abort", done, { once: true })
  })
}

/**
 * Fetch an authenticated response without consuming a successful body. Exports
 * keep their original stream and abort signal, while refusals share JSON recovery.
 */
export function fetchResponse(
  path: string,
  options: RequestInit = {},
  query?: Query,
): Promise<Response> {
  return direct(path, options, query, () => sendResponse(path, options, query))
}

async function sendResponse(
  path: string,
  options: RequestInit,
  query?: Query,
  tag?: string,
): Promise<Response> {
  const headers = new Headers(options.headers)
  if (tag) headers.set("If-None-Match", tag)
  const method = options.method ?? "GET"
  const read = ["GET", "HEAD", "OPTIONS", "TRACE"].includes(method.toUpperCase())
  if (!read) {
    for (const [key, value] of Object.entries({
      ...mutationHeaders(),
      ...networkPendingHeaders(path, method),
    }))
      headers.set(key, value)
  }
  const address = addressOf(path, query)
  const limit = method.toUpperCase() === "GET" ? earlyLimits.get(address) : undefined
  const remaining = limit ? limit.until - Date.now() : 0
  if (limit && remaining > 0) {
    if (!limit.short) {
      const { error } = limit
      throw new ApiError(error.status, error.code, error.message, error.confirmPhrase, {
        ...error,
        retryAfterMs: remaining,
      })
    }
    const session = answers.session()
    const signal = options.signal ? AbortSignal.any([options.signal, session]) : session
    await pause(remaining, signal)
    signal.throwIfAborted()
  }
  if (limit && earlyLimits.get(address) === limit) earlyLimits.delete(address)
  const send = () => fetch(API_BASE + address, { ...options, headers, credentials: "include" })
  // What is remembered goes both as a change leaves, so a page opened while it runs is not drawn
  // as it was before, and as it ends, for what was read in between. One that failed counts too:
  // the server may have done half of it.
  if (!read && writes.superseded(path))
    throw new ApiError(409, "reading_changed", "The data changed. Review it and try again.")
  const ended = read ? undefined : changing(path, method)
  let res: Response
  try {
    res = await send()
  } finally {
    ended?.()
  }
  // A read the rate limit refused is asked again once, after the wait the server named
  // (about a second): a panel that is not polled would otherwise show "too many requests"
  // until the page is reloaded. A write is not sent again behind the person's back.
  heed(res)
  const wait = read && !limit ? rateLimitWait(res) : undefined
  if (wait !== undefined) {
    await res.text().catch(() => undefined)
    await pause(wait, options.signal)
    res = await send()
    heed(res)
  }
  if (res.status === 304) {
    // If-None-Match uses weak comparison. Without our own candidate there is no body to read.
    const named = res.headers.get("ETag")
    if (tag && (named === null || named.replace(/^W\//, "") === tag.replace(/^W\//, ""))) return res
  }
  if (!res.ok) throw await responseError(res, path)
  return res
}

/** What every answer says beside its body: the allowance left, and a network change under way. */
function heed(res: Response) {
  noteAllowance(res.headers.get("RateLimit-Remaining"))
  const networkChange = res.headers.get("X-JD-Network-Change")
  if (networkChange && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("jd:network-change", { detail: networkChange }))
  }
}

/** What a page says when an answer arrived but could not be read. */
export const UNREADABLE_ANSWER =
  "The server's answer could not be read: it was cut off on the way, or is not what this page expects."

/**
 * The body of a JSON answer. Nothing for a 204 and for an empty body, which is
 * how a route says "done" with nothing to add.
 *
 * A body that is there and does not parse is a failure, `bad_response`. It
 * used to come back as `undefined` too, so an answer cut off by a proxy
 * timeout, or by a backend that died while writing it, was a successful read
 * of nothing and the page drew its empty state: "no containers" where the
 * truth was "could not read the containers".
 */
export async function readResponse<T>(res: Response, path: string): Promise<T> {
  if (!res.ok) throw await responseError(res, path)
  return parse<T>(await arrivalOf(res))
}

/** A shared answer carries at most one parsed copy, never kept in the address cache. */
type Arrival = {
  text: string
  receipt?: Receipt
  tag?: string
  status?: number
  kind?: string | null
  parsed?: unknown
}

async function arrivalOf(res: Response, address?: string): Promise<Arrival> {
  const arrival: Arrival = {
    text: res.status === 204 ? "" : await res.text(),
    tag: res.headers.get("ETag") ?? undefined,
    status: res.status,
    kind: res.headers.get("Content-Type"),
  }
  // A shared read can land before its first reader. Validate it before it can replace a good
  // body and ETag, even then. Unchanged text has already passed this check.
  if (address && arrival.text && answers.recall(address)?.text !== arrival.text)
    arrival.parsed = parse(arrival)
  return arrival
}

function parse<T>({ text, status = 200, kind }: Arrival): T {
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch (err) {
    // For the disclosure: what kind of thing arrived, never the thing itself.
    throw new ApiError(status, "bad_response", UNREADABLE_ANSWER, undefined, {
      raw: `${kind ?? "no content type"}, ${text.length} characters: ${errorMessage(err)}`,
      retryable: true,
    })
  }
}

/** Multipart POST through the same authenticated fetch/error path as JSON. */
export async function postForm<T>(
  path: string,
  body: FormData,
  opts: Pick<RequestOptions, "query" | "signal"> = {},
): Promise<T> {
  const res = await fetchResponse(
    path,
    {
      method: "POST",
      headers: mutationHeaders(),
      credentials: "include",
      signal: opts.signal,
      body,
    },
    opts.query,
  )
  return readResponse<T>(res, path)
}

export const get = <T>(path: string, query?: RequestOptions["query"], signal?: AbortSignal) =>
  api<T>(path, { query, signal })

export const post = <T>(
  path: string,
  body?: unknown,
  opts: Omit<RequestOptions, "method" | "body"> = {},
) => api<T>(path, { ...opts, method: "POST", body })

export const put = <T>(
  path: string,
  body?: unknown,
  opts: Omit<RequestOptions, "method" | "body"> = {},
) => api<T>(path, { ...opts, method: "PUT", body })

export const patch = <T>(
  path: string,
  body?: unknown,
  opts: Omit<RequestOptions, "method" | "body"> = {},
) => api<T>(path, { ...opts, method: "PATCH", body })

export const del = <T>(path: string, opts: Omit<RequestOptions, "method"> = {}) =>
  api<T>(path, { ...opts, method: "DELETE" })

/**
 * A POST that answers with a file rather than JSON: an export built per request, which a plain
 * link must not reach. The filename is the server's.
 */
export async function postFile(
  path: string,
  body: unknown,
  opts: Pick<RequestOptions, "confirm" | "signal"> = {},
): Promise<{ blob: Blob; filename: string }> {
  const headers: Record<string, string> = {
    ...mutationHeaders(),
    "Content-Type": "application/json",
  }
  if (opts.confirm) {
    headers["X-Confirm"] = encodeURIComponent(opts.confirm)
    headers["X-Confirm-Encoding"] = "uri"
  }
  const res = await fetchResponse(path, {
    method: "POST",
    headers,
    credentials: "include",
    signal: opts.signal,
    body: JSON.stringify(body),
  })
  if (!res.ok) return readResponse(res, path)
  const disposition = res.headers.get("Content-Disposition") ?? ""
  const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? "download"
  return { blob: await res.blob(), filename }
}

/** A plain-text read — a transcript — through the same authenticated fetch and errors. */
export async function getText(path: string, signal?: AbortSignal): Promise<string> {
  const res = await fetchResponse(path, { credentials: "include", signal })
  if (!res.ok) return readResponse<string>(res, path)
  return res.text()
}

/** Absolute URL for a download or archive link the browser follows directly. */
export function downloadUrl(path: string, query?: RequestOptions["query"]) {
  return buildUrl(path, query)
}

/**
 * WebSocket URL for a streaming endpoint.
 *
 * Next's rewrites proxy HTTP but not upgrade requests, so in development the
 * socket has to address the Go backend directly via NEXT_PUBLIC_WS_BASE.
 * Cookies ignore port when deciding same-site, so the session still travels.
 * In production both sit behind one reverse proxy and this is same-origin.
 */
export function wsUrl(path: string, query?: RequestOptions["query"]) {
  const explicit = process.env.NEXT_PUBLIC_WS_BASE
  const suffix = buildUrl(path, query)
  if (explicit) return `${explicit.replace(/^http/, "ws").replace(/\/$/, "")}${suffix}`
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:"
  return `${proto}//${window.location.host}${suffix}`
}
