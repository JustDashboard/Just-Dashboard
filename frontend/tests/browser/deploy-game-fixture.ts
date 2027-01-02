import type { Page } from "@playwright/test"
import { deployment, json, mockProject, now, project } from "./deploy-fixture"

/** A game project: the project answers as a Minecraft server, three players on it. */
export async function mockGame(page: Page) {
  await mockProject(page)
  await page.route("**/api/v1/deploy/7?log=false", (route) =>
    json(route, {
      project,
      running: false,
      deployment: { ...deployment, profile: "game", buildMethod: "image", activeRun: undefined },
    }),
  )
  await page.route("**/api/v1/deploy/7/game**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, "")
    const players = {
      supported: true,
      status: "available",
      online: 3,
      maximum: 20,
      names: ["Notch", "Alex", "Steve"],
      observedAt: now,
    }
    if (path === "/deploy/7/game")
      return json(route, {
        status: "available",
        blueprintId: "minecraft-java",
        edition: "java",
        containerId: "mc123",
        address: "play.example.test:25565",
        console: true,
        players,
        files: [],
      })
    if (path === "/deploy/7/game/players") return json(route, players)
    if (path === "/deploy/7/game/properties")
      return json(route, {
        status: "available",
        path: "/data/server.properties",
        values: { motd: "Old name", "max-players": "20", pvp: "true", difficulty: "normal" },
        restartRequired: true,
        known: [
          { key: "motd", kind: "text", label: "Server list description" },
          {
            key: "max-players",
            kind: "number",
            label: "Maximum players",
            minimum: 1,
            maximum: 1000,
          },
          { key: "pvp", kind: "boolean", label: "Player versus player" },
          {
            key: "difficulty",
            kind: "choice",
            label: "Difficulty",
            choices: [
              { value: "easy", label: "Easy" },
              { value: "normal", label: "Normal" },
            ],
          },
        ],
      })
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" })
  })
}
