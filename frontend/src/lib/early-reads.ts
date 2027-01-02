import { READS } from "@/lib/read-ahead-pages"

/**
 * The page's first readings, asked for by the document itself.
 *
 * A page that is loaded rather than walked to asks for nothing until the JavaScript is there and
 * the session is known: two waits in a row, with the page's own request after them. The session
 * already travels beside the JavaScript (`lib/session-probe.ts`), and what the most used pages
 * will ask for first is listed (`lib/read-ahead-pages.ts`), so the document's script sends those
 * at the same moment. Nothing is kept from the last visit for it: the answers are new, and the
 * server decides on each by the cookie it came with, as it would a second later.
 *
 * The session probe beside these reads must identify the account before any of them joins the
 * reads of the tab (`lib/session-probe.ts`). A page that mounts while one is on its way waits for
 * that one, and one that mounts after it draws it. A failed probe retires the whole batch.
 */

/** Where the document's own script leaves the requests it started, on `window`. */
export const EARLY_READS = "__jdReads"
export const EARLY_READS_CONTROL = "__jdReadsController"

/** One read the document started: its address, and its answer with the moment it came. */
export type EarlyRead = [address: string, answer: Promise<[res: Response, at: number]>]

/** For a nonced inline script in the root layout's `<head>`, beside the session's. */
export function earlyReadsScript(apiBase: string): string {
  // A read with a capability is left to the page: who is asking is not known here.
  const pages = READS.map(([page, reads]) => [page, reads.filter((r) => typeof r === "string")])
  const table = JSON.stringify(pages).replace(/</g, "\\u003c")
  const base = JSON.stringify(apiBase).replace(/</g, "\\u003c")
  return (
    `try{(function(){` +
    `var h=location.pathname.replace(/(.)\\/$/,"$1").split("/"),p=${table},i,n,w;` +
    `for(i=0;i<p.length;i++){w=p[i][0].split("/");n={};` +
    `if(w.length===h.length&&w.every(function(k,j){` +
    `if(k.charAt(0)!==":")return k===h[j];n[k]=h[j];return k===":id"?/^\\d+$/.test(h[j]):h[j]!==""})){` +
    `var c=window.${EARLY_READS_CONTROL}=new AbortController();` +
    `var reads=p[i][1];` +
    `if(h[1]==="deploy"&&n[":id"]&&new URLSearchParams(location.search).get("env")==="staging")` +
    `reads=reads.filter(function(a){return a.endsWith("/environments")});` +
    `window.${EARLY_READS}=reads.map(function(a){` +
    `a=a.replace(/:[a-z]+/g,function(k){return n[k]||k});` +
    `var r=fetch(${base}+a,{credentials:"include",signal:c.signal}).then(function(x){return[x,Date.now()]});` +
    `r.catch(function(){});return[a,r]});return}}` +
    `})()}catch(e){}`
  )
}

/** The reads the document started, once. None on the server, or where it started none. */
export function earlyReads(): EarlyRead[] {
  if (typeof window === "undefined") return []
  const holder = window as unknown as Record<string, EarlyRead[] | undefined>
  const started = holder[EARLY_READS] ?? []
  holder[EARLY_READS] = undefined
  return started
}
