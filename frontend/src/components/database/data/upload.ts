import { changedBy } from "@/lib/answers"
import { API_BASE, ApiError, errorFromResponse, mutationHeaders } from "@/lib/api"

/**
 * A multipart POST that says how much of the file has left the browser.
 *
 * `fetch` cannot: a body handed to it is sent with no word until the answer
 * comes back, and an import's answer comes only once every row is written. So
 * the file goes by `XMLHttpRequest`, as the file manager's uploads do, with
 * the same headers and the same errors as every other request the page makes
 * (`lib/api`): a refusal is an `ApiError`, a cancelled send rejects with the
 * signal's own reason.
 */
export function uploadForm<T>(
  path: string,
  body: FormData,
  options: {
    signal?: AbortSignal
    /** Bytes sent so far, of how many. */
    onProgress?: (sent: number, total: number) => void
  } = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const { signal, onProgress } = options
    if (signal?.aborted) {
      reject(new DOMException("The upload was cancelled", "AbortError"))
      return
    }
    const xhr = new XMLHttpRequest()
    changedBy(xhr, path)
    xhr.open("POST", `${API_BASE}${path}`)
    xhr.withCredentials = true
    for (const [key, value] of Object.entries(mutationHeaders())) xhr.setRequestHeader(key, value)
    const abort = () => xhr.abort()
    signal?.addEventListener("abort", abort)
    const settle = () => signal?.removeEventListener("abort", abort)
    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded, event.total)
      }
    }
    xhr.onload = () => {
      settle()
      const answer = readAnswer(xhr, path)
      if (answer instanceof ApiError) reject(answer)
      else resolve(answer as T)
    }
    xhr.onerror = () => {
      settle()
      reject(new Error("The connection dropped before the server answered."))
    }
    xhr.onabort = () => {
      settle()
      reject(new DOMException("The upload was cancelled", "AbortError"))
    }
    xhr.send(body)
  })
}

/** The answer of a finished request: its JSON, or the refusal it carries. */
export function readAnswer(
  xhr: Pick<XMLHttpRequest, "status" | "statusText" | "responseText">,
  path: string,
) {
  let parsed: unknown
  try {
    parsed = xhr.responseText ? JSON.parse(xhr.responseText) : undefined
  } catch {
    parsed = undefined
  }
  if (xhr.status >= 200 && xhr.status < 300) return parsed
  return errorFromResponse(xhr.status, xhr.responseText, path, xhr.statusText)
}
