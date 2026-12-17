import { chromium, expect, type Page } from "@playwright/test"
import { mkdir, rename, rm } from "node:fs/promises"
import { resolve } from "node:path"
import { mockOnboarding } from "../tests/browser/onboarding-fixture"

/**
 * The first-run question from sign-in to the sidebar it draws, recorded
 * against the onboarding fixture: a server with a project, databases and a
 * proxy, and a new account that has never been asked. The same walk as
 * `tests/browser/onboarding.spec.ts`, slowed to be watched, with the step
 * named in a caption, ending with a saved link and a search for a hidden page.
 *
 *   bun run build && bun run start --port 43117   # in another terminal
 *   bun scripts/record-onboarding.ts [directory]
 *
 * The files stay out of the repository: publish them on a pr-assets/* branch.
 */

const baseURL = process.env.JD_BROWSER_BASE_URL ?? "http://127.0.0.1:43117"
const output = resolve(process.argv[2] ?? "onboarding-recording")
const raw = resolve(output, "raw")
await mkdir(raw, { recursive: true })

const browser = await chromium.launch()
const context = await browser.newContext({
  baseURL,
  viewport: { width: 1280, height: 800 },
  recordVideo: { dir: raw, size: { width: 1280, height: 800 } },
})
const page = await context.newPage()
await mockOnboarding(page, { signedIn: false })

async function caption(page: Page, step: string, title: string) {
  await page.evaluate(
    ({ step, title }) => {
      document.querySelector("#recording-caption")?.remove()
      const box = document.createElement("div")
      box.id = "recording-caption"
      Object.assign(box.style, {
        // Top centre: the one place no step of this walk puts a control.
        position: "fixed",
        top: "12px",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: "10000",
        maxWidth: "520px",
        padding: "12px 18px",
        background: "#101820",
        color: "#f6f7f8",
        border: "1px solid #667582",
        borderRadius: "8px",
        pointerEvents: "none",
        font: "15px system-ui",
        boxShadow: "0 2px 12px #0008",
      })
      for (const [text, fontSize, color] of [
        [step, "11px", "#8bbaf5"],
        [title, "15px", "#f6f7f8"],
      ]) {
        const line = document.createElement("div")
        line.textContent = text
        Object.assign(line.style, { fontSize, color, marginTop: "3px", lineHeight: "1.35" })
        box.append(line)
      }
      document.body.append(box)
    },
    { step, title },
  )
}

const pause = (ms: number) => page.waitForTimeout(ms)

try {
  await page.goto("/")
  await expect(page).toHaveURL(/\/login$/)
  await caption(page, "1 · Sign in", "A new account signs in for the first time")
  await pause(900)
  await page.getByLabel("Username").pressSequentially("ion", { delay: 90 })
  await page
    .getByLabel("Password", { exact: true })
    .pressSequentially("Correct-Horse-Battery-9", { delay: 35 })
  await pause(400)
  await page.getByRole("button", { name: "Continue" }).click()

  await expect(page).toHaveURL(/\/welcome$/)
  await expect(page.getByText("4 databases here")).toBeVisible()
  await page.evaluate(() => document.querySelector("#recording-caption")?.remove())
  await page.mouse.move(1, 1)
  await page.screenshot({ animations: "disabled", path: resolve(output, "welcome-1280.png") })
  await caption(
    page,
    "2 · Essentials",
    "Suggestions reflect existing work. Pick Deployments on its own.",
  )
  await pause(1600)
  const extras = page.getByRole("group", { name: "Optional features" })
  await extras.getByRole("button", { name: /Deployments/ }).click()
  await pause(900)
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page).toHaveURL(/\/$/)
  const rail = page.getByRole("navigation", { name: "Sidebar", exact: true })
  await expect(rail.getByRole("link", { name: "Deployments" })).toBeVisible()
  await caption(page, "3 · Overview", "The dashboard shows only the sections you chose")
  await pause(1800)
  await rail.getByRole("link", { name: "Add features" }).click()
  const backups = page.getByRole("switch", { name: "Backups", exact: true })
  await expect(backups).toBeVisible()
  await page.evaluate(() => document.querySelector("#recording-caption")?.remove())
  await page.mouse.move(1, 1)
  await page.screenshot({
    animations: "disabled",
    path: resolve(output, "features-1280.png"),
    fullPage: true,
  })
  await caption(page, "4 · Add a feature", "Add Backups without changing anyone else’s workspace")
  await backups.click()
  await pause(1300)
  const bar = page.getByRole("region", { name: "Save changes" })
  await bar.getByRole("button", { name: /^Save/ }).click()
  await expect(bar).toContainText("Saved")
  await pause(1200)
  await caption(
    page,
    "5 · A link into a hidden section",
    "Open a project’s proxy site from its domain",
  )
  await page.goto("/deploy/7/settings/domains")
  const site = page.getByRole("link", { name: "just-dashboard-env-12.conf" })
  await expect(site).toBeVisible()
  await site.hover()
  await pause(1800)
  await site.click()

  await expect(page).toHaveURL(/\/proxy\/sites/)
  const note = page.locator("[data-slot=hidden-section-note]")
  await expect(note).toBeVisible()
  await caption(
    page,
    "6 · It still opens",
    "The rail goes into Proxy & TLS to say where you are, and that it is hidden",
  )
  await pause(1200)
  await note.getByRole("button", { name: "Show it" }).hover()
  await pause(2400)

  await caption(page, "7 · Search reaches every page", "Ctrl+K → certificates")
  await page.keyboard.press("Control+k")
  const dialog = page.getByRole("dialog", { name: "Command palette" })
  const input = dialog.getByRole("combobox", { name: "Search dashboard" })
  await expect(input).toBeFocused()
  await pause(900)
  await input.pressSequentially("certificates", { delay: 70 })
  await pause(2200)
  await page.keyboard.press("Escape")
  await pause(600)
} finally {
  const video = page.video()
  await context.close()
  if (video) await rename(await video.path(), resolve(output, "onboarding.webm"))
  await rm(raw, { recursive: true, force: true })
  await browser.close()
}
