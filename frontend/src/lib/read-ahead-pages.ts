import type { Capability } from "@/lib/types"

/** An address, or one with the capability its page asks for it with. */
export type Read = string | [address: string, needs: Capability]

const PROJECT: Read[] = [
  "/deploy/:id",
  "/deploy/:id/environments",
  "/deploy/:id/runs?view=engine&scope=production",
]
const DATABASE: Read[] = ["/databases/", "/databases/:id", "/databases/drivers"]
const PROXY: Read[] = ["/proxy/vhosts", "/certificates/", "/proxy/streams/", "/ports"]

/**
 * What the most used pages ask for first, spelled as they ask for it: a page whose first reads
 * are here has them on their way before it is opened (`lib/read-ahead.ts`).
 *
 * A read may stand here only if it is answered from the host itself and is not one the server
 * writes down: no audit log, no search, no scan, nothing of GitHub's, no registry and no update
 * check. What the server lets only some accounts read is listed with the capability it needs,
 * which a test beside the routes holds (`backend/internal/api/routes_read_ahead_test.go`).
 *
 * It is one the page asks with `usePoll`: a page that asks by itself (the map's arrangement, which
 * is edited in place) does not look at what is already on its way, and the request would be sent
 * twice. `scripts/page-loads.ts` counts those.
 * A word that starts with a colon is taken from the link; `:id` is a number.
 * `tests/browser/instant-pages.spec.ts` opens every page listed and holds each to asking for
 * exactly these, so a line that goes out of date fails there instead of costing a request each
 * time a hand passes over a link.
 */
export const READS: [page: string, reads: Read[]][] = [
  ["/processes/services", ["/systemd/"]],
  ["/processes/pm2", ["/pm2/"]],
  ["/processes/scheduled", ["/cron/users", "/cron/system", "/systemd/timers"]],
  ["/map", ["/map/"]],
  ["/deploy", ["/deploy/?view=fleet", "/deploy/traffic"]],
  ["/deploy/:id", PROJECT],
  ["/deploy/:id/deployments", PROJECT],
  ["/deploy/:id/runtime", PROJECT],
  ["/deploy/:id/logs", PROJECT],
  ["/docker/containers", ["/docker/ping"]],
  ["/docker/containers/:name", ["/docker/ping", "/docker/containers/:name"]],
  ["/docker/stacks", ["/docker/ping", "/docker/stacks/"]],
  ["/docker/stacks/:name", ["/docker/ping", "/docker/stacks/:name"]],
  ["/docker/images", ["/docker/ping", "/docker/images/"]],
  ["/docker/volumes", ["/docker/ping", "/docker/volumes/"]],
  ["/docker/volumes/:name", ["/docker/ping", "/docker/volumes/:name"]],
  ["/docker/networks", ["/docker/ping", "/docker/networks/"]],
  ["/databases/:id", DATABASE],
  ["/databases/:id/data", DATABASE],
  ["/databases/:id/performance", DATABASE],
  ["/git", ["/git/"]],
  ["/network", ["/network/overview"]],
  ["/network/interfaces", ["/network/links", "/network/namespaces"]],
  ["/network/vpn", [["/network/vpn", "system.admin"]]],
  ["/network/connections", ["/connections", "/ports/meta"]],
  ["/proxy", ["/proxy/status", ...PROXY]],
  ["/proxy/sites", ["/proxy/status", ...PROXY]],
  ["/proxy/certificates", ["/proxy/status", ...PROXY]],
  ["/proxy/ports", ["/proxy/status", ...PROXY]],
  ["/security/ssh", [["/ssh/config", "system.admin"]]],
  ["/backups", ["/backups/"]],
  ["/packages", ["/packages/"]],
  ["/system-users", [["/system-users/?system=false", "system.admin"]]],
]

/**
 * Of those, the ones that make the host work: every process's descriptors walked for the sockets
 * they hold, several git commands in every checkout, the package manager or pm2 started. The
 * document asks for them, since it is the page being opened. A link does not: it may be one that
 * the hand, the finger or the Tab key only comes past.
 */
export const DEAR: ReadonlySet<string> = new Set([
  "/ports",
  "/connections",
  "/network/overview",
  "/git/",
  "/packages/",
  "/pm2/",
])
