import type { Page, Route } from "@playwright/test"
import { mountLike, VOLUMES, volumeLike } from "./docker-volumes-fixture"

/**
 * A volume's Files view against a small file system the mock keeps in
 * memory: the shop's uploads and its database, a bind volume whose files are
 * a folder on the server, one bound from outside the folders the dashboard
 * may open, and an empty one. Laid over `mockVolumes`; the later route is
 * asked first.
 */

const at = (name: string) => `/var/lib/docker/volumes/${name}/_data`
export const UPLOADS = at("shop_uploads")
export const PGDATA = at("shop_pgdata")
/** Where the bind volume's files are, which Docker binds onto its mountpoint. */
export const MEDIA = "/srv/shop/media"
/** A bind volume's folder outside JD_FILE_ROOTS. */
export const REFUSED = "/mnt/archive/shop"

/** A volume whose options bind a folder on the server, mounted by the shop's web container. */
export const BIND_VOLUME = volumeLike("shop_media", {
  size: 0,
  refCount: -1,
  created: 24 * 20,
  mountType: "bind",
  options: { type: "none", o: "bind", device: MEDIA },
  usedBy: [mountLike("shop-web-1", "/app/public/media", true)],
})

/** A bind volume whose folder this dashboard may not open. */
export const REFUSED_VOLUME = volumeLike("shop_archive", {
  size: 0,
  refCount: -1,
  created: 24 * 20,
  mountType: "bind",
  options: { type: "none", o: "bind", device: REFUSED },
})

/** A plugin's volume nothing running uses: its files are not on this server now. */
export const PARKED_VOLUME = volumeLike("media-archive", {
  size: -1,
  refCount: -1,
  created: 24 * 160,
  driver: "rclone",
  usedBy: [mountLike("n8n", "/archive")],
})

/** Every volume the list has, and the three above. */
export const FILE_VOLUMES = [...VOLUMES, BIND_VOLUME, REFUSED_VOLUME, PARKED_VOLUME]

const now = new Date().toISOString()
// A 1×1 transparent PNG: all the viewer needs to show a picture.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

type Node = { name: string; isDir: boolean; size: number; text?: string }
type Call = { method: string; path: string; query: URLSearchParams; body: unknown }

const dir = (name: string): Node => ({ name, isDir: true, size: 0 })
const file = (name: string, size: number, text?: string): Node => ({
  name,
  isDir: false,
  size,
  text,
})

function entryOf(parent: string, node: Node) {
  return {
    name: node.name,
    path: `${parent}/${node.name}`,
    size: node.size,
    mode: node.isDir ? "drwxr-xr-x" : "-rw-r--r--",
    modeOctal: node.isDir ? "0755" : "0644",
    isDir: node.isDir,
    isSymlink: false,
    modified: now,
    owner: "999",
    group: "999",
    uid: 999,
    gid: 999,
    mimeHint: node.name.endsWith(".md") ? "markdown" : undefined,
  }
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

const fail = (route: Route, status: number, code: string, message: string) =>
  json(route, { error: { code, message } }, status)

export async function mockVolumeFiles(page: Page) {
  const tree = new Map<string, Node[]>([
    [
      UPLOADS,
      [
        dir("products"),
        dir("avatars"),
        file("config.json", 2048, '{ "cdn": "https://cdn.example.com" }\n'),
        file("notes.md", 43, "# Uploads\n\nResized nightly at 02:00.\n"),
        file("banner.png", PNG.length),
        file("export.log", 3 * 1024 * 1024, "ok\n"),
      ],
    ],
    [
      `${UPLOADS}/products`,
      [file("p1.png", PNG.length), file("list.csv", 120, "id,name\n1,web\n")],
    ],
    [`${UPLOADS}/avatars`, []],
    [
      PGDATA,
      [
        dir("base"),
        dir("global"),
        dir("pg_wal"),
        file("PG_VERSION", 3, "16\n"),
        file("postgresql.conf", 29 * 1024, "max_connections = 100\n"),
        file("pg_hba.conf", 5 * 1024, "local all all trust\n"),
      ],
    ],
    [`${PGDATA}/base`, []],
    [MEDIA, [file("cover.png", PNG.length), file("credits.txt", 18, "Photos: the shop\n")]],
    [at("scratch"), []],
    [at("nextcloud_db"), []],
    // The plugin's volume while jellyfin runs: what the plugin mounts there.
    [at("jellyfin-media"), [dir("movies"), dir("shows")]],
  ])
  const calls: Call[] = []
  const trash: { id: string; from: string; node: Node }[] = []
  const split = (path: string) => [path.slice(0, path.lastIndexOf("/")), path.split("/").pop()!]
  const find = (path: string) => {
    const [parent, name] = split(path)
    return tree.get(parent)?.find((n) => n.name === name)
  }
  const take = (path: string) => {
    const [parent, name] = split(path)
    const list = tree.get(parent) ?? []
    const index = list.findIndex((n) => n.name === name)
    return index >= 0 ? list.splice(index, 1)[0] : undefined
  }
  const put = (path: string, node: Node) => {
    const [parent, name] = split(path)
    tree.get(parent)?.push({ ...node, name })
  }

  await page.routeWebSocket("**/api/v1/files/watch**", (socket) => socket.close())
  await page.route("**/api/v1/files/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const target = url.searchParams.get("path") ?? ""
    const method = request.method()
    if (method !== "GET") {
      let body: unknown = null
      try {
        body = request.postDataJSON()
      } catch {
        body = null
      }
      calls.push({ method, path, query: url.searchParams, body })
    }
    // The Overview's Contents is measured by the volumes fixture's own walk.
    if (path === "/files/usage") return route.fallback()
    if (target === REFUSED || target.startsWith(`${REFUSED}/`))
      return fail(route, 403, "outside_root", `${target} is outside the permitted roots`)
    if (path === "/files/places")
      return json(route, { home: "/root", roots: ["/"], places: [], bookmarks: [], colours: {} })
    if (path === "/files/stat") {
      if (tree.has(target)) return json(route, entryOf(split(target)[0], dir(split(target)[1])))
      const node = find(target)
      return node
        ? json(route, entryOf(split(target)[0], node))
        : fail(route, 404, "not_found", "not found")
    }
    if (path === "/files/list") {
      const nodes = tree.get(target)
      if (!nodes) return fail(route, 404, "not_found", "not found")
      return json(route, {
        path: target,
        parent: split(target)[0] || "/",
        roots: ["/"],
        entries: nodes.map((node) => entryOf(target, node)),
      })
    }
    if (path === "/files/preview" || path === "/files/read") {
      if (path === "/files/preview" && tree.has(target)) {
        const nodes = tree.get(target)!
        return json(route, {
          path: target,
          name: split(target)[1],
          modified: now,
          modeOctal: "0755",
          kind: "dir",
          size: 0,
          editable: false,
          childCount: nodes.length,
          dirCount: nodes.filter((node) => node.isDir).length,
          fileCount: nodes.filter((node) => !node.isDir).length,
        })
      }
      const node = find(target)
      if (!node) return fail(route, 404, "not_found", "not found")
      const base = { path: target, name: node.name, modified: now, modeOctal: "0644" }
      if (node.name.endsWith(".png"))
        return json(route, {
          ...base,
          kind: "image",
          mime: "image/png",
          size: node.size,
          editable: false,
          width: 1,
          height: 1,
        })
      if (path === "/files/read")
        return json(route, {
          ...base,
          content: node.text ?? "",
          size: node.size,
          language: node.name.endsWith(".md") ? "markdown" : "plaintext",
          binary: node.text === undefined,
        })
      return json(route, {
        ...base,
        kind: "text",
        size: node.size,
        editable: node.text !== undefined,
        text: node.text ?? "",
        lines: (node.text ?? "").split("\n").length,
        owner: "999",
        group: "999",
      })
    }
    if (path === "/files/raw")
      return route.fulfill({ status: 200, contentType: "image/png", body: PNG })
    if (path === "/files/trash/check")
      return json(route, { path: target, available: true, keepDays: 30 })
    if (path === "/files/delete") {
      const node = take(target)
      if (!node) return fail(route, 404, "not_found", "not found")
      const id = `t${trash.length}`.padEnd(32, "0")
      trash.push({ id, from: target, node })
      return json(route, {
        trashed: true,
        path: target,
        item: {
          id,
          name: node.name,
          originalPath: target,
          deletedAt: now,
          deletedBy: "operator",
          expiresAt: now,
          isDir: node.isDir,
          isSymlink: false,
          size: node.size,
          sizeKnown: true,
          owner: "999",
          group: "999",
          mode: "-rw-r--r--",
          modeOctal: "0644",
          folder: "/var/lib/just-dashboard/.jd-trash",
        },
      })
    }
    if (path === "/files/trash/restore") {
      const { id } = request.postDataJSON()
      const index = trash.findIndex((item) => item.id === id)
      if (index < 0) return fail(route, 404, "not_in_trash", "gone")
      const [item] = trash.splice(index, 1)
      put(item.from, item.node)
      return json(route, { path: item.from, name: item.node.name })
    }
    if (path === "/files/move" || path === "/files/copy") {
      const { from, to } = request.postDataJSON()
      const node = path === "/files/move" ? take(from) : find(from)
      if (!node) return fail(route, 404, "not_found", "not found")
      put(to, node)
      return json(route, { identity: `entry-${calls.length}` })
    }
    if (path === "/files/upload") {
      const name = url.searchParams.get("name") ?? "desktop.txt"
      tree.get(target)?.push(file(name, 12))
      return json(route, { uploaded: [name], path: target }, 201)
    }
    if (path === "/files/changes") return json(route, { path: target, fingerprint: "steady" })
    if (path === "/files/context") return fail(route, 404, "not_found", "not found")
    if (path === "/files/find" || path === "/files/search")
      return json(route, { root: target, hits: [], truncated: false, visited: 3, elapsedMs: 1 })
    return json(route, [])
  })
  return { calls }
}
