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
 * What comes back joins the reads of the tab as if a component had asked (`lib/api.ts`): a page
 * that mounts while one is on its way waits for that one, and one that mounts after it draws it.
 * An answer that is a refusal is dropped without a word. Whoever is signed out or may not read it
 * is told by the page's own request, if there ever is one.
 */

/** Where the document's own script leaves the requests it started, on `window`. */
const EARLY_READS = "__jdReads"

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
    `window.${EARLY_READS}=p[i][1].map(function(a){` +
    `a=a.replace(/:[a-z]+/g,function(k){return n[k]||k});` +
    `var r=fetch(${base}+a,{credentials:"include"}).then(function(x){return[x,Date.now()]});` +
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
