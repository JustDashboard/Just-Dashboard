import type { Page, Route } from "@playwright/test"
import { baseDetailOf, inventory, mockContainerPage, N8N } from "./container-page-fixture"

/**
 * A container's Storage tab against a small file system the mock keeps in
 * memory, over everything else the container page reads
 * (`container-page-fixture.ts`): n8n's volume and its bind of a folder on the
 * server, which the Files manager on the tab lists, moves, renames, uploads
 * into and sends to the Trash.
 */

export const VOLUME = "/var/lib/docker/volumes/automations_n8n_data/_data"
export const BIND = "/srv/automations/files"
/** Where the bind's source leads when it is a link (`linkedBind`). */
export const BIND_REAL = "/mnt/disk2/automations-files"
/** Where the volume's `cache` link is listed: outside the volume, on this server. */
export const OUTSIDE = "/var/cache/elsewhere"

const now = new Date().toISOString()
// A 1×1 transparent PNG: all the viewer needs to show a picture.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

type Node = {
  name: string
  isDir: boolean
  size: number
  text?: string
  link?: string
  /** Where the server says a link ends, every link on the way followed. */
  end?: string
}
type Call = { method: string; path: string; query: URLSearchParams; body: unknown }

/** `gallery.md` and the pictures it draws, `p0.png` onwards, each on a line of its own. */
function gallery(count: number): Node[] {
  if (count === 0) return []
  const names = Array.from({ length: count }, (_, index) => `p${index}.png`)
  const text = names.map((name) => `![${name}](${name})`).join("\n\n")
  return [
    { name: "gallery.md", isDir: false, size: text.length, text },
    ...names.map((name) => ({ name, isDir: false, size: PNG.length })),
  ]
}

const dir = (name: string): Node => ({ name, isDir: true, size: 0 })
const file = (name: string, size: number, text?: string): Node => ({
  name,
  isDir: false,
  size,
  text,
})
const link = (name: string, target: string, isDir: boolean, end?: string): Node => ({
  name,
  isDir,
  size: target.length,
  link: target,
  end,
})

function entryOf(parent: string, node: Node) {
  return {
    name: node.name,
    path: `${parent}/${node.name}`,
    size: node.size,
    mode: node.isDir ? "drwxr-xr-x" : "-rw-r--r--",
    modeOctal: node.isDir ? "0755" : "0644",
    isDir: node.isDir,
    isSymlink: node.link !== undefined,
    linkTarget: node.link,
    linkEnd: node.end,
    modified: now,
    owner: "node",
    group: "node",
    uid: 1000,
    gid: 1000,
    mimeHint: node.name.endsWith(".md") ? "markdown" : undefined,
  }
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
}

const notFound = (route: Route) =>
  json(route, { error: { code: "not_found", message: "not found" } }, 404)

type Mount = ReturnType<typeof baseDetailOf>["mounts"][number]

export async function mockContainerStorage(
  page: Page,
  options: Parameters<typeof mockContainerPage>[1] & {
    /** n8n's mounts, changed: a read-only bind, say. */
    mounts?: (mounts: Mount[]) => Mount[]
    /** Where n8n's `--tmpfs` memory mounts sit, which Docker keeps apart from its mounts. */
    tmpfs?: string[]
    /** The bind's source is a link to BIND_REAL, so the server lists it there. */
    linkedBind?: boolean
    /** What `docker diff` says n8n wrote. */
    changes?: { path: string; kind: string }[]
    /** The bind's source is a device on this server, as `/dev/urandom` bound in is. */
    deviceBind?: boolean
    /** A Markdown file in `binaryData` drawing this many pictures beside it (`gallery.md`). */
    gallery?: number
  } = {},
) {
  await mockContainerPage(page, options)
  const n8n = inventory.find((one) => one.id === N8N)!
  if (options.mounts || options.tmpfs) {
    const detail = baseDetailOf(n8n)
    const changed = {
      ...detail,
      mounts: options.mounts ? options.mounts(detail.mounts) : detail.mounts,
      tmpfs: options.tmpfs,
    }
    await page.route(`**/api/v1/docker/containers/${N8N}`, (route) => json(route, changed))
  }
  if (options.changes) {
    const changes = options.changes
    await page.route(`**/api/v1/docker/containers/${N8N}/changes`, (route) => json(route, changes))
  }
  const measured: URLSearchParams[] = []
  await page.route(`**/api/v1/docker/containers/${N8N}/writable-layer**`, (route) => {
    const query = new URL(route.request().url()).searchParams
    measured.push(query)
    const paths = query.getAll("path")
    return json(route, {
      containerId: N8N,
      name: "automations-n8n-1",
      measuredAt: now,
      total: 96 * 1024 * 1024,
      accounted: paths.length * 12 * 1024 * 1024,
      state: "measured",
      method: "`du -x -s -k` run inside the container",
      entries: paths.map((path) => ({
        path,
        size: 12 * 1024 * 1024,
        persistent: true,
        kind: "data",
      })),
      unbacked: [],
    })
  })
  const MB = 1024 * 1024
  const tree = new Map<string, Node[]>([
    [
      VOLUME,
      [
        dir("binaryData"),
        dir("nodes"),
        file("config", 214, '{ "encryptionKey": "…" }\n'),
        file("database.sqlite", 41 * MB),
        file("n8nEventLog.log", 3 * MB),
        file("notes.md", 64, "# Workflows\n\nBackups run nightly at 02:00.\n"),
        file("logo.png", PNG.length),
        // A link inside the volume to a folder beside it, one out of it by an
        // absolute path, a file out of it by a relative one, and one whose
        // target reads as inside but which the server lists somewhere else.
        link("current", "nodes", true),
        link("backups", "/srv/backups", true),
        link("token", "../../../secrets/n8n-token", false),
        link("cache", "nodes/../cache-store", true),
      ],
    ],
    [OUTSIDE, [file("outside.txt", 9, "not n8n's\n")]],
    [`${VOLUME}/binaryData`, gallery(options.gallery ?? 0)],
    [
      `${VOLUME}/nodes`,
      [
        file("package.json", 120, '{ "name": "installed-nodes" }\n'),
        // A link to a link that leads out, which its own target does not say,
        // and a picture out of the volume.
        link("hop", "../backups", true, "/srv/backups"),
        link("shot.png", "/srv/shots/shot.png", false, "/srv/shots/shot.png"),
        // Pictures and a link in a rendered file: one beside it in the volume,
        // the rest on this server outside it.
        file(
          "readme.md",
          160,
          [
            "# Nodes",
            "",
            "![logo](../logo.png) ![shot](/srv/shots/shot.png) ![above](../../../../etc/os.png)",
            "",
            "Kept in [the backups](/srv/backups).",
            "",
            // Inside by its words, but through `hop`, which the server follows out.
            "![hopped](hop/pic.png) See [the hopped notes](hop/notes.txt).",
            "",
          ].join("\n"),
        ),
      ],
    ],
    [BIND, [file("invoices.csv", 2048, "date,total\n2026-12-01,40\n"), dir("exports")]],
    [`${BIND}/exports`, []],
  ])
  // A path the browser asks about, as the tree keeps it: a linked bind's
  // folders are listed under where the link leads, and asked for there.
  const real = options.linkedBind ? BIND_REAL : null
  const keyOf = (path: string) =>
    real && (path === real || path.startsWith(`${real}/`)) ? BIND + path.slice(real.length) : path
  const listedAs = (path: string) =>
    real && (path === BIND || path.startsWith(`${BIND}/`)) ? real + path.slice(BIND.length) : path
  // A link to a folder is listed at the folder it leads to.
  const resolved = (path: string) =>
    path === `${VOLUME}/cache` ? OUTSIDE : path === `${VOLUME}/current` ? `${VOLUME}/nodes` : path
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
    const at = resolved(keyOf(url.searchParams.get("path") ?? ""))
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
    if (path === "/files/places")
      return json(route, { home: "/root", roots: ["/"], places: [], bookmarks: [], colours: {} })
    if (path === "/files/stat") {
      // The server says a path with every folder on the way followed.
      if (at.startsWith(`${VOLUME}/nodes/hop/`))
        return json(route, entryOf("/srv/backups", file(split(at)[1], 2048)))
      if (options.deviceBind && at === BIND)
        return json(route, { ...entryOf(split(at)[0], file(split(at)[1], 0)), mode: "Dcrw-rw-rw-" })
      if (tree.has(at)) return json(route, entryOf(split(at)[0], dir(split(at)[1])))
      // As on most servers, the zone file bound in is a link to the zone.
      if (at === "/etc/localtime")
        return json(route, entryOf("/etc", link("localtime", "/usr/share/zoneinfo/Etc/UTC", false)))
      const node = find(at)
      return node ? json(route, entryOf(split(at)[0], node)) : notFound(route)
    }
    if (path === "/files/list") {
      const nodes = tree.get(at)
      if (!nodes) return notFound(route)
      const shown = listedAs(at)
      return json(route, {
        path: shown,
        parent: split(shown)[0] || "/",
        roots: ["/"],
        entries: nodes.map((node) => entryOf(shown, node)),
      })
    }
    if (path === "/files/preview" || path === "/files/read") {
      // A folder the manager stands in (a mount's own root among them) is
      // read as a folder, as the server reads it.
      if (path === "/files/preview" && tree.has(at))
        return json(route, {
          path: at,
          name: at.split("/").pop(),
          modified: now,
          modeOctal: "0755",
          kind: "dir",
          size: 0,
          editable: false,
          childCount: tree.get(at)!.length,
          dirCount: tree.get(at)!.filter((node) => node.isDir).length,
          fileCount: tree.get(at)!.filter((node) => !node.isDir).length,
        })
      const node = find(at)
      if (!node) return notFound(route)
      const base = { path: at, name: node.name, modified: now, modeOctal: "0644" }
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
        kind: node.isDir ? "dir" : "text",
        size: node.size,
        editable: node.text !== undefined,
        text: node.text ?? "",
        lines: (node.text ?? "").split("\n").length,
        owner: "node",
        group: "node",
      })
    }
    if (path === "/files/raw")
      return route.fulfill({ status: 200, contentType: "image/png", body: PNG })
    if (path === "/files/trash/check")
      return json(route, { path: at, available: true, keepDays: 30 })
    if (path === "/files/delete") {
      const node = take(at)
      if (!node) return notFound(route)
      const id = `t${trash.length}`.padEnd(32, "0")
      trash.push({ id, from: at, node })
      return json(route, {
        trashed: true,
        path: at,
        item: {
          id,
          name: node.name,
          originalPath: at,
          deletedAt: now,
          deletedBy: "operator",
          expiresAt: now,
          isDir: node.isDir,
          isSymlink: false,
          size: node.size,
          sizeKnown: true,
          owner: "node",
          group: "node",
          mode: "-rw-r--r--",
          modeOctal: "0644",
          folder: "/var/lib/just-dashboard/.jd-trash",
        },
      })
    }
    if (path === "/files/trash/restore") {
      const { id } = request.postDataJSON()
      const index = trash.findIndex((item) => item.id === id)
      if (index < 0) return json(route, { error: { code: "not_in_trash", message: "gone" } }, 404)
      const [item] = trash.splice(index, 1)
      put(item.from, item.node)
      return json(route, { path: item.from, name: item.node.name })
    }
    if (path === "/files/move" || path === "/files/copy") {
      const { from, to } = request.postDataJSON()
      const node = path === "/files/move" ? take(from) : find(from)
      if (!node) return notFound(route)
      put(to, node)
      return json(route, { identity: `entry-${calls.length}` })
    }
    if (path === "/files/upload") {
      const name = url.searchParams.get("name") ?? "desktop.txt"
      tree.get(at)?.push(file(name, 12))
      return json(route, { uploaded: [name], path: at }, 201)
    }
    if (path === "/files/changes") return json(route, { path: at, fingerprint: "steady" })
    if (path === "/files/context") return notFound(route)
    if (path === "/files/find") {
      // Every name under the folder asked about that holds the words.
      const q = (url.searchParams.get("q") ?? "").toLowerCase()
      const hits = [...tree.entries()]
        .filter(([folder]) => folder === at || folder.startsWith(`${at}/`))
        .flatMap(([folder, nodes]) =>
          nodes
            .filter((node) => q && node.name.toLowerCase().includes(q))
            .map((node) => ({
              path: `${folder}/${node.name}`,
              name: node.name,
              rel: `${folder}/${node.name}`.slice(at.length + 1),
              dir: folder.slice(at.length + 1) || ".",
              isDir: node.isDir,
              size: node.size,
              modified: now,
              score: 1,
            })),
        )
      return json(route, { root: at, hits, truncated: false, visited: 9, elapsedMs: 1 })
    }
    if (path === "/files/search")
      return json(route, { root: at, hits: [], truncated: false, visited: 3, elapsedMs: 1 })
    return json(route, [])
  })

  await page.route("**/api/v1/docker/containers/*/migration-plan**", (route) =>
    json(route, {
      container: "n8n",
      service: "n8n",
      stack: "automations",
      path: new URL(route.request().url()).searchParams.get("path"),
      size: 0,
      volume: "automations_n8n_cache",
      steps: [
        { title: "Create the volume", detail: "A new named volume.", reversible: true },
        { title: "Copy the data out while it is stopped", detail: "Stop first.", reversible: true },
      ],
      commands: [
        "docker volume create automations_n8n_cache",
        "docker stop automations-n8n-1",
        "docker cp automations-n8n-1:/home/node/.cache/n8n/. - | docker run --rm -i -v automations_n8n_cache:/dest alpine tar -xf - -C /dest",
        "docker compose up -d n8n",
      ],
      composePatch:
        "services:\n  n8n:\n    volumes:\n      - automations_n8n_cache:/home/node/.cache/n8n\n",
      warnings: ["Nothing here has been carried out."],
    }),
  )
  return { calls, trash, tree, measured }
}
