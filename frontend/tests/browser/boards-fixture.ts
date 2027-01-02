import { type Page } from "@playwright/test"
import { deployment } from "./deploy-fixture"

/**
 * One drawing and the API that keeps it.
 */

const now = new Date().toISOString()

type Scene = {
  elements: unknown[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}
export type Put = { name: string; revision: number; scene: Scene; merge?: boolean }
type Refusal = { status: number; code: string; message: string }
type BoardPreview = {
  background: string
  count: number
  elements: Record<string, unknown>[]
  resources: { kind: string; id?: number }[]
}

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * The boards API as the Go handler behaves: names are trimmed and required, a
 * scene without elements, appState and files is refused, and a stale revision
 * is a conflict. A mock that accepted anything is how a save that could never
 * succeed against the real server passed this spec. Images a scene still
 * carries are moved into the file store on save, as the handler moves them.
 */
export async function mockBoards(
  page: Page,
  scene: Scene = { elements: [], appState: {}, files: {} },
) {
  const board = {
    name: "Untitled board",
    revision: 1,
    scene,
    puts: [] as Put[],
    refuse: null as Refusal | null,
    deletedWith: null as string | null,
    /** What the server derives from the scene on save; the list draws it. */
    preview: undefined as BoardPreview | undefined,
    files: new Map<string, { type: string; body: Buffer }>(),
    fileReads: [] as string[],
    library: { libraryItems: [] as unknown[], revision: 0 },
    fetched: [] as string[],
    prompts: [] as string[],
  }
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api\/v1/, "")
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
    const refuse = ({ status, code, message }: Refusal) =>
      json({ error: { code, message } }, status)
    const detail = () => ({ id: 1, name: board.name, revision: board.revision, createdAt: now })
    const fileIds = () => [...board.files.keys()].sort()
    if (path === "/auth/session") {
      return json({
        authenticated: true,
        needsTotp: false,
        needsEnrollment: false,
        require2fa: false,
        capabilities: ["read", "service.control", "destructive", "system.admin"],
        user: { id: 1, username: "operator", role: "admin", totpEnabled: true },
      })
    }
    if (path === "/boards/" && request.method() === "GET") {
      return json(
        board.deletedWith === null ? [{ ...detail(), updatedAt: now, preview: board.preview }] : [],
      )
    }
    if (path === "/boards/" && request.method() === "POST") {
      return json({ ...detail(), scene: board.scene, updatedAt: now }, 201)
    }
    if (path === "/boards/library" && request.method() === "GET") return json(board.library)
    if (path === "/boards/library" && request.method() === "PUT") {
      const body = request.postDataJSON() as { libraryItems: unknown[]; revision: number }
      if (body.revision !== board.library.revision) {
        return refuse({ status: 409, code: "library_conflict", message: "library changed" })
      }
      board.library = { libraryItems: body.libraryItems, revision: body.revision + 1 }
      return json({ revision: board.library.revision })
    }
    if (path === "/boards/library/fetch") {
      board.fetched.push((request.postDataJSON() as { url: string }).url)
      return json({ type: "excalidrawlib", version: 2, libraryItems: [libraryItem] })
    }
    if (path === "/boards/diagram") {
      board.prompts.push((request.postDataJSON() as { prompt: string }).prompt)
      return json({ mermaid: "flowchart LR\n  web[Storefront] --> db[(Orders)]" })
    }
    const file = path.match(/^\/boards\/1\/files\/(.+)$/)
    if (file && request.method() === "PUT") {
      const known = board.files.has(file[1])
      board.files.set(file[1], {
        type: request.headers()["content-type"],
        body: request.postDataBuffer() ?? Buffer.alloc(0),
      })
      return json({ id: file[1] }, known ? 200 : 201)
    }
    if (file && request.method() === "GET") {
      board.fileReads.push(file[1])
      const stored = board.files.get(file[1])
      if (!stored) return refuse({ status: 404, code: "board_file_not_found", message: "no file" })
      return route.fulfill({ status: 200, contentType: stored.type, body: stored.body })
    }
    if (path === "/system/host") return json({ hostname: "atlas", uptimeSeconds: 7200 })
    if (path === "/system/metrics") {
      return json({ cpu: { totalPercent: 12 }, memory: { usedPercent: 41 }, uptimeSeconds: 7200 })
    }
    if (path === "/boards/1" && request.method() === "GET") {
      return json({ ...detail(), scene: board.scene, fileIds: fileIds(), updatedAt: now })
    }
    if (path === "/boards/1" && request.method() === "PUT") {
      const body = request.postDataJSON() as Put
      board.puts.push(body)
      if (board.refuse) return refuse(board.refuse)
      const name = body.name.trim()
      if (!name) {
        return refuse({
          status: 400,
          code: "bad_request",
          message: "board name must be between 1 and 100 characters",
        })
      }
      const s = body.scene as unknown as Record<string, unknown>
      if (
        !isObject(s) ||
        !Array.isArray(s.elements) ||
        !isObject(s.appState) ||
        !isObject(s.files)
      ) {
        return refuse({
          status: 400,
          code: "bad_request",
          message:
            "board revision and scene are required; scene must contain elements, appState, and files",
        })
      }
      if (!body.merge && body.revision !== board.revision) {
        return refuse({ status: 409, code: "board_conflict", message: "board changed" })
      }
      const files: Record<string, unknown> = {}
      for (const [id, entry] of Object.entries(body.scene.files)) {
        const { mimeType, dataURL } = entry as { mimeType: string; dataURL: string }
        if (typeof dataURL !== "string" || !dataURL.startsWith(`data:${mimeType};base64,`)) {
          files[id] = entry
          continue
        }
        board.files.set(id, { type: mimeType, body: Buffer.from(dataURL.split(",")[1], "base64") })
      }
      board.name = name
      board.scene = { ...body.scene, files }
      board.revision++
      return json({
        ...detail(),
        fileIds: fileIds(),
        ...(body.merge && { remoteElements: [] }),
        updatedAt: now,
      })
    }
    if (path === "/boards/1" && request.method() === "DELETE") {
      board.deletedWith = board.name
      return route.fulfill({ status: 204 })
    }
    if (path === "/databases/fleet") {
      return json({
        connections: [{ id: 7, name: "Orders", driver: "postgres", ok: true }],
        unreachable: [],
        needsCredentials: [],
        checkedAt: now,
      })
    }
    if (path === "/deploy/" && url.searchParams.get("view") === "fleet") {
      return json({ deployments: [{ ...deployment, id: 4, name: "Storefront" }], activeWork: [] })
    }
    if (path === "/deploy/") return json([{ id: 4, name: "Storefront", enabled: true }])
    return json([])
  })
  // A room nobody else is in: the relay never says hello, so the editor saves
  // as it does alone. The live spec below plays the relay itself.
  await page.routeWebSocket(/\/api\/v1\/boards\/\d+\/live/, () => {})
  return board
}

export const libraryItem = {
  id: "rack",
  status: "published",
  created: 1,
  name: "Rack",
  elements: [
    {
      type: "rectangle",
      id: "rack-shape",
      x: 0,
      y: 0,
      width: 120,
      height: 200,
      version: 1,
      versionNonce: 1,
      seed: 1,
      isDeleted: false,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      angle: 0,
      groupIds: [],
      frameId: null,
      roundness: null,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
    },
  ],
}
