import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import { ingressOnly, json, mockProxy, user } from "./proxy-fixtures"
import { expectPressBox, expectPressBoxes } from "./press-box"
import { expectPhoneBack, expectPhoneScreen } from "./phone-screen"
import { risen } from "./risen"
import { expectTextFits } from "./text-fit"
import { carrying, mockCarrying } from "./fixtures/proxy/stream-traffic"
import {
  dropInPath,
  heldStream,
  includePlan,
  moduleNotInstalled,
  streamEntry,
  streamStatus,
} from "./fixtures/proxy/streams"

test.use({ viewport: { width: 1440, height: 900 } })

/**
 * The Streams page, checked for the ways it used to say something untrue: a
 * snippet that breaks nginx on a host without the stream module, a rename
 * that replaced another stream, "Save for later" that reloaded anyway, a
 * delete or a save whose reload failed reported as done or as not applied,
 * `allow all` counted as a restriction, and hand-written files saved back
 * wider than they were.
 */

const bastion = streamEntry({
  name: "bastion",
  listen: 2222,
  protocol: "tcp",
  upstream: "10.0.0.9:22",
  allowFrom: ["10.0.0.0/8"],
})

/** The listing, answered for GET; every other method falls through to the caller's handler. */
async function listing(page: Page, status: Record<string, unknown>) {
  await page.route("**/api/v1/proxy/streams/", (route) =>
    route.request().method() === "GET" ? json(route, streamStatus(status)) : route.fallback(),
  )
}

/** Captures what the form posts to save, and answers it. */
async function onSave(page: Page, answer: (route: Route) => Promise<void> | void) {
  const bodies: Record<string, unknown>[] = []
  await page.route("**/api/v1/proxy/streams/", (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    bodies.push(route.request().postDataJSON())
    return answer(route)
  })
  return bodies
}

function saved(overrides: Record<string, unknown> = {}) {
  return {
    name: "bastion",
    path: "/etc/nginx/streams/bastion.conf",
    content: "",
    warnings: [],
    reloaded: true,
    ...overrides,
  }
}

/** A stream's own Settings, where its form is since 0.8.7. */
async function openSettings(page: Page, name: string) {
  await page.goto(`/proxy/streams/${encodeURIComponent(name)}?tab=settings`)
  const settings = page.locator("[data-slot='stream-settings']")
  await expect(settings).toBeVisible()
  return settings
}

/** The settings column's one floating Save. */
const saveBar = (page: Page) => page.getByRole("region", { name: "Save changes" })

/**
 * What a field takes, read from the ⓘ beside its label and put away again.
 * By the keyboard: the tip opens on focus and stays while the form under the
 * pointer moves, and Escape would close the sheet with it.
 */
async function fieldHelp(page: Page, form: Locator, label: string) {
  const tip = form
    .getByText(label, { exact: true })
    .locator("xpath=..")
    .getByRole("button", { name: "What this setting does" })
  await tip.focus()
  const text = (await page.getByRole("tooltip").textContent()) ?? ""
  await tip.blur()
  return text
}

async function fillNew(page: Page) {
  const sheet = page.getByRole("dialog")
  await sheet.getByRole("textbox", { name: "Name", exact: true }).fill("replica")
  await sheet.getByRole("textbox", { name: "Listen on", exact: true }).fill("6432")
  await sheet.getByLabel("Forward to").fill("10.0.0.5:5432")
  return sheet
}

test("the stream module comes before the include on a host without it", async ({ page }) => {
  await mockProxy(page, { included: false })
  await listing(page, { included: false, module: moduleNotInstalled })
  await page.goto("/proxy/streams")

  // This host: pasting the stream block first would stop nginx reloading, so
  // the module is the step with a button, and the include waits for it.
  await expect(page.getByText("This nginx cannot forward streams yet")).toBeVisible()
  const steps = page.getByRole("list", { name: "Before a stream can forward" })
  await expect(steps.getByText("not installed")).toBeVisible()
  await expect(page.getByRole("button", { name: "Install libnginx-mod-stream" })).toBeVisible()
  await expect(steps.getByText("after the module")).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0)
  await expect(page.getByText("Or add it by hand")).toHaveCount(0)
  await expect(page.getByText("stream {")).toHaveCount(0)
  await expect(page.getByText("nginx is not reading these yet")).toHaveCount(0)

  await page.getByRole("button", { name: "Prepare a stream" }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByText("This will not forward anything yet")).toBeVisible()
  await expect(sheet.getByText(/nginx has no stream module/)).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Save for later" })).toBeVisible()
})

test("a stream block nginx cannot read is an outage, said as one", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, {
    included: true,
    module: moduleNotInstalled,
    streams: [
      {
        ...bastion,
        state: "not-read",
        stateReason: "This nginx has no stream module, so it cannot read a stream.",
      },
    ],
  })
  await page.goto("/proxy/streams")
  await expect(page.getByText("nginx.conf has a stream block this nginx cannot read")).toBeVisible()
  await expect(page.getByText(/every reload is refused/)).toBeVisible()
  await expect(page.locator("[data-slot='choice-row']").getByText("not read")).toBeVisible()
  // The steps above say why; the card does not say it again.
  await expect(
    page.getByText("This nginx has no stream module, so it cannot read a stream."),
  ).toHaveCount(0)
  // nginx's test fails on the stream block for every file, so no save can
  // pass: nothing offers to make one.
  await expect(page.getByRole("button", { name: "Prepare a stream" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New stream" })).toHaveCount(0)
  const settings = await openSettings(page, "bastion")
  await expect(settings.getByText("No stream can pass nginx’s test yet")).toBeVisible()
  await expect(
    settings.getByText("nginx’s test fails until it has the stream module."),
  ).toBeVisible()
  await expect(settings.getByRole("textbox", { name: "Listen on", exact: true })).toBeDisabled()
  await expect(saveBar(page)).toHaveCount(0)
  await expect(settings.getByText("This will not forward anything yet")).toHaveCount(0)
})

// nginx reads a file included inside http — as http — and its test refuses
// proxy_pass there, so every reload on the host fails. Saying "nginx is not
// reading these" beside a Reload that can only fail was the opposite of it.
test("a stream nginx cannot read says what in nginx stops it on its Overview", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, {
    included: true,
    module: moduleNotInstalled,
    streams: [
      {
        ...bastion,
        state: "not-read",
        stateReason: "This nginx has no stream module, so it cannot read a stream.",
      },
    ],
  })
  await page.goto("/proxy/streams/bastion")
  const engine = page.locator("[data-slot='reading-line']").filter({ hasText: /^nginx/ })
  await expect(engine).toContainText("Has no stream module")
  await expect(engine.getByText("Has no stream module")).toHaveClass(/text-destructive/)
  await expect(engine).toContainText("/etc/nginx/streams/bastion.conf")
})

test("the streams tool retains native invalid-configuration feedback", async ({ page }) => {
  await mockProxy(page, { included: false })
  await listing(page, { included: false, includedIn: "http", streams: [bastion] })
  await page.goto("/proxy/streams")

  await expect(page.getByText("These files stop every nginx reload")).toBeVisible()
  await expect(
    page.getByText(/includes \/etc\/nginx\/streams inside http, where a stream/),
  ).toBeVisible()
  await expect(page.getByText(/every reload is refused — for every site/)).toBeVisible()
  await expect(page.getByText(/Move the include into a stream block of its own/)).toBeVisible()
  await expect(page.getByText("Deleting the files below also ends the refusals.")).toBeVisible()
  await expect(page.getByText("every reload refused")).toBeVisible()
  await expect(page.getByText(/not reading these/)).toHaveCount(0)
  await expect(page.getByText("not read by nginx")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Prepare a stream" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New stream" })).toHaveCount(0)

  const settings = await openSettings(page, "bastion")
  // nginx reads the directory, as http: it is not "not read yet".
  await expect(
    settings.getByText("nginx reads this directory inside http, where its test refuses a stream."),
  ).toBeVisible()
  await expect(settings.getByText(/does not read this directory yet/)).toHaveCount(0)
  await expect(settings.getByText(/includes this directory inside http/)).toBeVisible()
  await expect(
    settings.getByText(/with files there, it refuses every reload on this host/),
  ).toBeVisible()
  await expect(settings.getByText(/Move the include into a top-level stream block/)).toBeVisible()
  await expect(saveBar(page)).toHaveCount(0)

  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "More actions for bastion" }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText(
    "nginx reads these inside http, where its test refuses them, so port 2222 was never forwarded.",
  )
  await expect(dialog).not.toContainText("not reading these")
  await expect(dialog.getByRole("button", { name: "Delete and reload" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Cancel" }).click()

  // The Overview reports it with the module outage's weight, not as streams
  // nginx merely ignores.
})

// Ubuntu's default: no stream module. Moving the include into a stream block
// there swaps one outage for another, so the include comes out and the
// module goes in before any stream block is offered.
test("with no stream module, a misplaced include comes out before the module and the block", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  await listing(page, {
    included: false,
    includedIn: "http",
    module: moduleNotInstalled,
    streams: [bastion],
  })
  await page.goto("/proxy/streams")
  await expect(page.getByText("These files stop every nginx reload")).toBeVisible()
  await expect(
    page.getByText(
      /Take out that include, which ends the refusals\. Install libnginx-mod-stream, the package with nginx's stream module\. Then add this/,
    ),
  ).toBeVisible()
  await expect(page.getByText(/Move the include/)).toHaveCount(0)

  const settings = await openSettings(page, "bastion")
  await expect(
    settings.getByText(
      /Take that include out\. Install libnginx-mod-stream, the package with nginx's stream module\. Then add this stream block/,
    ),
  ).toBeVisible()
  await expect(settings.getByText(/Move the include/)).toHaveCount(0)
})

test("an empty directory included inside http is named, and nothing offers a save", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  await listing(page, { included: false, includedIn: "http" })
  await page.goto("/proxy/streams")
  // An empty directory passes nginx's test wherever it is included: no outage.
  await expect(page.getByText("This directory is included in the wrong place")).toBeVisible()
  await expect(
    page.getByText(/includes \/etc\/nginx\/streams inside http, where nginx does not read/),
  ).toBeVisible()
  await expect(page.getByText("These files stop every nginx reload")).toHaveCount(0)
  await expect(page.getByText(/not reading these/)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Prepare a stream" })).toHaveCount(0)
})

test("the module notice names an include inside http on a host without the module", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  await listing(page, { included: false, includedIn: "http", module: moduleNotInstalled })
  await page.goto("/proxy/streams")
  await expect(page.getByText("This nginx cannot forward streams yet")).toBeVisible()
  await expect(page.getByText(/Install libnginx-mod-stream/).first()).toBeVisible()
  await expect(
    page.getByText(/includes \/etc\/nginx\/streams inside http instead, where its test refuses/),
  ).toBeVisible()
  // The module can go in from here; the include in http comes out by hand.
  await expect(page.getByRole("button", { name: "Install libnginx-mod-stream" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0)
  await expect(page.getByText("These files stop every nginx reload")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Prepare a stream" })).toHaveCount(0)
})

test("save for later does not reload, and says the file was not tested", async ({ page }) => {
  await mockProxy(page, { included: false })
  const bodies = await onSave(page, (route) =>
    json(route, saved({ name: "replica", reloaded: false })),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "Prepare a stream" }).click()
  const sheet = await fillNew(page)
  await expect(sheet.getByText(/its test cannot check this file/)).toBeVisible()
  await sheet.getByRole("button", { name: "Save for later" }).click()

  await expect(page.getByText("replica saved, not yet live")).toBeVisible()
  expect(bodies).toHaveLength(1)
  expect(bodies[0].reload).toBe(false)
  expect(bodies[0].previous).toBe("")
})

test("renaming says so, and names the file it came from", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, { streams: [bastion] })
  const bodies = await onSave(page, (route) =>
    json(route, saved({ name: "ssh", renamed: "bastion" })),
  )
  const settings = await openSettings(page, "bastion")
  await settings.getByRole("textbox", { name: "Name", exact: true }).fill("ssh")
  await expect(
    settings.getByText(
      "Saving renames bastion.conf to ssh.conf and keeps the old file as bastion.conf.bak.",
    ),
  ).toBeVisible()
  await saveBar(page).getByRole("button", { name: "Save" }).click()

  await expect(page.getByText("bastion renamed to ssh saved and reloaded")).toBeVisible()
  // The page follows the stream to its new name.
  await expect(page).toHaveURL(/\/proxy\/streams\/ssh\?tab=settings$/)
  const body = bodies[0] as { previous: string; reload: boolean; spec: Record<string, unknown> }
  expect(body.previous).toBe("bastion")
  expect(body.reload).toBe(true)
  expect(body.spec.name).toBe("ssh")
  // The listing's own fields would be refused by the save as unknown.
  for (const field of ["path", "managed", "open", "unsupported"]) {
    expect(body.spec).not.toHaveProperty(field)
  }
})

test("a port in use lands on the field, with the way to see who holds it", async ({ page }) => {
  await mockProxy(page, { included: true })
  await onSave(page, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "port_in_use",
          message: "port 6432/tcp is already in use by postgres (pid 900) — 6433 is free",
          field: "spec.listen",
        },
      }),
    }),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()

  const refusal = sheet.getByRole("alert")
  await expect(refusal).toContainText("already in use by postgres (pid 900) — 6433 is free")
  await expect(refusal.getByRole("link", { name: "See who holds it" })).toHaveAttribute(
    "href",
    "/proxy/ports",
  )
  // The sheet stays open on the refused value; changing it clears the refusal.
  await sheet.getByRole("textbox", { name: "Listen on", exact: true }).fill("6433")
  await expect(sheet.getByRole("alert")).toHaveCount(0)
})

test("a reload that fails after a clean test is saved, not 'Not applied'", async ({ page }) => {
  await mockProxy(page, { included: true })
  await onSave(page, (route) =>
    json(
      route,
      saved({
        name: "replica",
        reloaded: false,
        reloadError: "nginx: [alert] kill(1234, 1) failed (3: No such process)",
      }),
    ),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  await fillNew(page)
  await page.getByRole("dialog").getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("replica saved, reload failed")).toBeVisible()
  await expect(page.getByText(/No such process/)).toBeVisible()
  await expect(page.getByText("Not saved")).toHaveCount(0)
})

test("a delete whose reload failed says the port is still forwarded", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, { streams: [bastion] })
  let deleted = ""
  await page.route("**/api/v1/proxy/streams/bastion", (route) => {
    deleted = route.request().method()
    return json(route, {
      name: "bastion",
      reloaded: false,
      reloadError: "nginx refused to reload because its configuration test fails: nginx: [emerg] …",
    })
  })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "More actions for bastion" }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Delete and reload" }).click()

  await expect(page.getByText("Delete bastion completed")).toBeVisible()
  await expect(page.getByText("nginx did not reload")).toBeVisible()
  await expect(page.getByText(/Port 2222 is still forwarded until nginx reloads/)).toBeVisible()
  expect(deleted).toBe("DELETE")
})

test("allow all is open to anyone, and counted so", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, {
    streams: [
      {
        ...streamEntry({
          name: "everyone",
          listen: 7000,
          protocol: "tcp",
          upstream: "10.0.0.5:7000",
        }),
        allowFrom: ["all"],
        open: true,
      },
      bastion,
    ],
  })
  await page.goto("/proxy/streams")
  await expect(
    page.locator("[data-slot='host-identity']").getByText("1 open to anyone"),
  ).toBeVisible()
  const cards = page.locator("[data-slot='choice-row']")
  await expect(cards.first()).toContainText("everyone")
  await expect(cards.first().getByText("anyone", { exact: true })).toBeVisible()
})

test("a hand-written file opens read-only, with the file itself to hand", async ({ page }) => {
  await mockProxy(page, { included: true })
  const manual = {
    ...streamEntry({
      name: "legacy",
      listen: 6000,
      protocol: "tcp",
      upstream: "10.0.0.5:6000",
      address: "127.0.0.1",
    }),
    managed: false,
    unsupported: ["deny rules", "2 upstream servers"],
  }
  await listing(page, { streams: [manual] })
  let read = ""
  await page.route("**/api/v1/proxy/config?**", (route) => {
    read = new URL(route.request().url()).searchParams.get("path") ?? ""
    return json(route, { content: "server { listen 127.0.0.1:6000; }\n" })
  })
  await page.goto("/proxy/streams")

  const card = page.locator("[data-slot='choice-row']").first()
  // A loopback bind is shown as one, and the stream's page says who wrote the file.
  await expect(card.getByText("127.0.0.1:6000 → 10.0.0.5:6000")).toBeVisible()
  await card.getByRole("link", { name: "Open legacy" }).click()
  await expect(page.locator("[data-slot='host-identity']")).toContainText("written by hand")

  const sheet = await openSettings(page, "legacy")
  await expect(sheet.getByText("Written by hand", { exact: true })).toBeVisible()
  await expect(sheet.getByText(/uses deny rules, 2 upstream servers/)).toBeVisible()
  await expect(sheet.getByRole("textbox", { name: "Listen on", exact: true })).toBeDisabled()
  await expect(saveBar(page)).toHaveCount(0)

  await sheet.getByRole("button", { name: "Edit the file" }).click()
  const editor = page.getByRole("dialog", { name: "legacy.conf" })
  await expect(editor.getByText("/etc/nginx/streams/legacy.conf").first()).toBeVisible()
  expect(read).toBe("/etc/nginx/streams/legacy.conf")
})

test("UDP asks how a session ends, and the preview warns in full", async ({ page }) => {
  await mockProxy(page, { included: true })
  const previews: { spec: Record<string, unknown> }[] = []
  await page.route("**/api/v1/proxy/streams/preview", (route) => {
    previews.push(route.request().postDataJSON())
    return json(route, {
      content: "# Managed by Just Dashboard.\n",
      warnings: [
        "A stream has no authentication of any kind — anything that can reach this port is through to the backend.",
        "On UDP, nginx puts the PROXY header in front of the first datagram of every session.",
      ],
    })
  })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  await sheet.getByRole("radio", { name: "UDP", exact: true }).click()
  await expect(sheet.getByText("UDP sessions")).toBeVisible()
  await sheet.getByRole("radio", { name: "One reply" }).click()
  // What the choice means is behind the field's label, not a line under it.
  await expect(sheet.getByText(/Each reply ends the session/)).toHaveCount(0)
  expect(await fieldHelp(page, sheet, "UDP sessions")).toContain("Each reply ends the session")

  // Every warning, not only the first.
  await expect(sheet.getByText(/no authentication of any kind — anything that can/)).toBeVisible()
  await expect(sheet.getByText(/in front of the first datagram/)).toBeVisible()
  await expect.poll(() => previews.at(-1)?.spec.udpMode).toBe("request")
})

test("a preview refusal reads as a sentence", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.route("**/api/v1/proxy/streams/preview", (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "bad_request",
          message: "the upstream must look like 10.0.0.5:5432 or unix:/run/app.sock",
        },
      }),
    }),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  await expect(
    sheet.getByText("the upstream must look like 10.0.0.5:5432 or unix:/run/app.sock"),
  ).toBeVisible()
  await expect(sheet.getByText(/ApiError/)).toHaveCount(0)
})

/** Answers the DELETE of one stream and records the path it was sent to. */
async function onDelete(page: Page, answer: Record<string, unknown>) {
  const paths: string[] = []
  await page.route(
    (url) => url.pathname.startsWith("/api/v1/proxy/streams/"),
    (route) => {
      if (route.request().method() !== "DELETE") return route.fallback()
      paths.push(new URL(route.request().url()).pathname)
      return json(route, answer)
    },
  )
  return paths
}

test("an unreadable stream file is deleted without a port or a backup promised", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await listing(page, {
    streams: [
      {
        ...streamEntry({ name: "secret", listen: 0, protocol: "tcp", upstream: "" }),
        open: false,
        managed: false,
        error: "open /etc/nginx/streams/secret.conf: permission denied",
      },
    ],
  })
  const paths = await onDelete(page, {
    name: "secret",
    reloaded: true,
    unread: "open /etc/nginx/streams/secret.conf: permission denied",
  })
  await page.goto("/proxy/streams")
  const card = page.locator("[data-slot='choice-row']").first()
  await expect(card.getByText("unreadable")).toBeVisible()
  await expect(card.getByText(/permission denied/)).toBeVisible()
  // Its page says why; it has no form to open.
  await page.getByRole("button", { name: "More actions for secret" }).click()
  await expect(page.getByRole("menuitem", { name: "Edit" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "More actions for secret" }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()

  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("nginx reloads without it.")
  await expect(dialog).toContainText("It could not be read, so no copy of it is kept.")
  await expect(dialog).not.toContainText("Port 0")
  await expect(dialog).not.toContainText(".bak")
  await dialog.getByRole("button", { name: "Delete and reload" }).click()
  await expect(page.getByText("Delete secret completed")).toBeVisible()
  await expect(page.getByText("No copy was kept")).toHaveCount(0)
  expect(paths).toEqual(["/api/v1/proxy/streams/secret"])
})

test("a link to nothing is deleted as a link, by its encoded name", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, {
    streams: [
      {
        ...streamEntry({ name: "a+b", listen: 0, protocol: "tcp", upstream: "" }),
        open: false,
        managed: false,
        link: "../streams-available/gone.conf",
        unsupported: ["a symbolic link"],
        error: "it links to ../streams-available/gone.conf, which does not exist",
      },
    ],
  })
  const paths = await onDelete(page, {
    name: "a+b",
    reloaded: true,
    link: "../streams-available/gone.conf",
  })
  await page.goto("/proxy/streams")
  const card = page.locator("[data-slot='choice-row']").first()
  await expect(card.getByText(/which does not exist/)).toBeVisible()
  await page.getByRole("button", { name: "More actions for a+b" }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText(
    "This removes the link only, not ../streams-available/gone.conf.",
  )
  await expect(dialog).not.toContainText(".bak")
  await dialog.getByRole("button", { name: "Delete and reload" }).click()
  await expect(page.getByText("Delete a+b completed")).toBeVisible()
  // The server unescapes it; sent raw, + would be read as itself or a space.
  expect(paths).toEqual(["/api/v1/proxy/streams/a%2Bb"])
})

test("a readable file whose delete could not keep a copy says so", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, { streams: [bastion] })
  await onDelete(page, {
    name: "bastion",
    reloaded: true,
    unread: "open /etc/nginx/streams/bastion.conf: permission denied",
  })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "More actions for bastion" }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  await expect(page.getByRole("dialog")).toContainText("The file is kept as bastion.conf.bak.")
  await page.getByRole("dialog").getByRole("button", { name: "Delete and reload" }).click()
  await expect(page.getByText("No copy was kept")).toBeVisible()
  await expect(page.getByText(/bastion.conf could not be read when it was deleted/)).toBeVisible()
})

test("a linked stream opens read-only, and its delete keeps what it points to", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const linked = {
    ...streamEntry({
      name: "linked",
      listen: 20003,
      protocol: "tcp",
      upstream: "10.0.0.5:6000",
      allowFrom: ["10.0.0.0/8"],
    }),
    managed: false,
    link: "../streams-available/linked.conf",
    unsupported: ["a symbolic link"],
  }
  await listing(page, { streams: [linked] })
  await page.goto("/proxy/streams/linked")
  await expect(page.locator("[data-slot='host-identity']")).toContainText("a symbolic link")

  const sheet = await openSettings(page, "linked")
  await expect(sheet.getByText(/uses a symbolic link, which this form cannot keep/)).toBeVisible()
  await expect(sheet.getByText(/It links to \.\.\/streams-available\/linked\.conf\./)).toBeVisible()
  await expect(saveBar(page)).toHaveCount(0)
  await expect(sheet.getByRole("button", { name: "Edit the file" })).toBeVisible()

  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "More actions for linked" }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Port 20003 stops being forwarded as soon as nginx reloads.")
  await expect(dialog).toContainText(
    "This removes the link only, not ../streams-available/linked.conf.",
  )
})

test("a plain listen port reads as every IPv4 address, not as a restriction", async ({ page }) => {
  await mockProxy(page, { included: true })
  const plain = {
    ...streamEntry({
      name: "plain",
      listen: 20003,
      protocol: "tcp",
      upstream: "192.168.1.5:6000",
      allowFrom: ["192.168.1.0/24"],
      address: "0.0.0.0",
    }),
    managed: false,
  }
  await listing(page, { streams: [plain] })
  await page.goto("/proxy/streams")
  const card = page.locator("[data-slot='choice-row']").first()
  await expect(card.getByText("20003 → 192.168.1.5:6000")).toBeVisible()
  await expect(card).not.toContainText("0.0.0.0")
  await page.goto("/proxy/streams/plain")
  const port = page.locator("[data-slot='host-identity']").getByText("20003", { exact: true })
  await expect(port).toHaveAttribute("title", "Every IPv4 address")
  await expect(page.locator("[data-slot='host-identity']")).not.toContainText("0.0.0.0")

  const sheet = await openSettings(page, "plain")
  await expect(sheet.getByRole("combobox", { name: "Listening address" })).toContainText(
    "Every address",
  )
  // What the choice means is behind the field's label.
  expect(await fieldHelp(page, sheet, "Address")).toBe(
    "Every address this host has, including any added later.",
  )
  await expect(sheet.getByRole("switch", { name: "Listen on IPv6 too" })).toHaveAttribute(
    "aria-checked",
    "false",
  )
  await expect(sheet.getByText(/Only on 0\.0\.0\.0/)).toHaveCount(0)
})

test("a read-only account can inspect streams without edit controls", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, { streams: [bastion] })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/streams")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)
  await expect(page.getByRole("button", { name: "New stream" })).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for bastion" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy port" })).toBeVisible()
  for (const verb of ["Edit", "Test", "Pause", "Duplicate", "Raw file", "Delete"]) {
    await expect(page.getByRole("menuitem", { name: verb })).toHaveCount(0)
  }
  await page.keyboard.press("Escape")

  // Its page is open to every account; nothing on it changes the stream.
  await page.getByRole("link", { name: "Open bastion" }).click()
  await expect(page).toHaveURL(/\/proxy\/streams\/bastion$/)
  await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible()
  await expect(page.getByRole("tab", { name: "Settings" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Test" })).toHaveCount(0)
  await page.getByRole("button", { name: "More actions for bastion" }).click()
  await expect(page.getByRole("menuitem", { name: "Copy upstream" })).toBeVisible()
  for (const verb of ["Pause", "Delete", "Raw file", "Duplicate", "Trace in Network"]) {
    await expect(page.getByRole("menuitem", { name: verb })).toHaveCount(0)
  }
  await page.keyboard.press("Escape")
  // A link to Settings lands on the Overview.
  await page.goto("/proxy/streams/bastion?tab=settings")
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true")
  await expect(page.locator("[data-slot='stream-settings']")).toHaveCount(0)
})

test("without nginx the page says so and offers nothing to save", async ({ page }) => {
  await mockProxy(page, { included: false })
  await page.route("**/api/v1/proxy/status", (route) =>
    json(route, {
      nginx: false,
      caddy: false,
      nginxDir: "/etc/nginx",
      caddyFile: "/etc/caddy/Caddyfile",
      certbot: false,
    }),
  )
  await listing(page, {
    included: false,
    module: { state: "unknown", usable: false, detail: "nginx was not found on this host" },
  })
  await page.goto("/proxy/streams")
  // The section's own install screen, not a paragraph with nowhere to go.
  await expect(page.getByText("nginx is not installed on this host")).toBeVisible()
  await expect(
    page.getByRole("heading", { name: "Put nginx in front of this server" }),
  ).toBeVisible()
  await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Prepare a stream" })).toHaveCount(0)
  await expect(page.getByText("nginx is not reading these yet")).toHaveCount(0)
})

test("behind the Caddy ingress the page says what streams need and offers no install", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  await page.route("**/api/v1/proxy/status", (route) => json(route, ingressOnly))
  await listing(page, {
    included: false,
    module: { state: "unknown", usable: false, detail: "nginx was not found on this host" },
  })
  await page.goto("/proxy/streams")
  const missing = page.locator("[data-slot='missing-thing']")
  await expect(missing).toContainText(
    "Streams forward TCP and UDP through nginx's stream module; this server's sites are served by the Caddy ingress.",
  )
  await expect(missing.getByRole("link", { name: "Sites" })).toHaveAttribute("href", "/proxy/sites")
  // Caddy holds 80 and 443 here: an nginx installed to answer on them is not the next step.
  await expect(page.getByRole("button", { name: /^Install nginx/ })).toHaveCount(0)
  await expect(page.getByText("nginx answers on ports 80 and 443")).toHaveCount(0)
  await expect(page.locator("[data-slot='engine-setup']")).toHaveCount(0)
  await expect(page.locator("[data-slot='host-identity']")).toContainText("Needs nginx")
  await expect(page.getByRole("button", { name: "New stream" })).toHaveCount(0)
})

test("TCP+UDP is one choice, and asks how its UDP sessions end", async ({ page }) => {
  await mockProxy(page, { included: true })
  const bodies = await onSave(page, (route) => json(route, saved({ name: "replica" })))
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  await expect(sheet.getByText("UDP sessions")).toHaveCount(0)
  await sheet.getByRole("radio", { name: "TCP+UDP" }).click()
  await expect(sheet.getByText("UDP sessions")).toBeVisible()
  await sheet.getByRole("radio", { name: "One reply" }).click()
  expect(await fieldHelp(page, sheet, "UDP sessions")).toBe(
    "Each reply ends the session: one question, one answer, as DNS works. TCP connections are not affected.",
  )
  await sheet.getByRole("button", { name: "Save and reload" }).click()

  await expect(page.getByText("replica saved and reloaded")).toBeVisible()
  const spec = bodies[0].spec as Record<string, unknown>
  expect(spec.protocol).toBe("both")
  expect(spec.udpMode).toBe("request")
})

test("timeouts are typed as 90s, 10m or 1h, and a wrong one is caught before the save", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const previews: { spec: Record<string, unknown> }[] = []
  await page.route("**/api/v1/proxy/streams/preview", (route) => {
    previews.push(route.request().postDataJSON())
    return json(route, { content: "# Managed by Just Dashboard.\n", warnings: [] })
  })
  const bodies = await onSave(page, (route) => json(route, saved({ name: "replica" })))
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  const save = sheet.getByRole("button", { name: "Save and reload" })

  await sheet.getByLabel("Idle timeout").fill("10x")
  await expect(sheet.getByRole("alert")).toHaveText("Write it as 90s, 10m or 1h30m, up to 24h.")
  await expect(sheet.getByLabel("Idle timeout")).toHaveAttribute("aria-invalid", "true")
  await expect(save).toBeDisabled()
  await expect(sheet.getByText("Correct the timeout, and the nginx appears here.")).toBeVisible()

  await sheet.getByLabel("Idle timeout").fill("1h30m")
  await sheet.getByLabel("Connect timeout").fill("5s")
  await expect(sheet.getByRole("alert")).toHaveCount(0)
  await expect.poll(() => previews.at(-1)?.spec.timeout).toBe(5400)
  expect(previews.at(-1)?.spec.connectTimeout).toBe(5)
  await save.click()

  await expect(page.getByText("replica saved and reloaded")).toBeVisible()
  const spec = bodies[0].spec as Record<string, unknown>
  expect(spec.timeout).toBe(5400)
  expect(spec.connectTimeout).toBe(5)
})

// A typed 0 was read as empty: nothing was sent, nginx's default was saved,
// and the field went on saying 0. nginx takes 0 and drops every connection.
test("a timeout of 0 is refused, not saved as nginx's default", async ({ page }) => {
  await mockProxy(page, { included: true })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  const save = sheet.getByRole("button", { name: "Save and reload" })
  const idle = sheet.getByLabel("Idle timeout")
  const connect = sheet.getByLabel("Connect timeout")

  await idle.fill("0")
  await expect(sheet.getByRole("alert")).toHaveText(
    "0 makes nginx drop every connection at once. Leave it empty for nginx's 10m.",
  )
  await expect(idle).toHaveAttribute("aria-invalid", "true")
  await expect(save).toBeDisabled()
  await expect(sheet.getByText("Correct the timeout, and the nginx appears here.")).toBeVisible()

  await idle.fill("")
  await connect.fill("0s")
  await expect(sheet.getByRole("alert")).toHaveText(
    "0 makes nginx drop every connection at once. Leave it empty for nginx's 60s.",
  )
  await expect(connect).toHaveAttribute("aria-invalid", "true")
  await expect(idle).not.toHaveAttribute("aria-invalid", "true")
  await expect(save).toBeDisabled()

  await connect.fill("")
  await expect(sheet.getByRole("alert")).toHaveCount(0)
  await expect(save).toBeEnabled()
})

test("a stream's timeouts open as they would be typed, and save unchanged", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, { streams: [{ ...bastion, timeout: 3600, connectTimeout: 90 }] })
  const bodies = await onSave(page, (route) => json(route, saved()))
  await page.goto("/proxy/streams/bastion")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("1h idle timeout")
  await expect(identity).toContainText("1m 30s connect timeout")

  const sheet = await openSettings(page, "bastion")
  await expect(sheet.getByLabel("Idle timeout")).toHaveValue("1h")
  await expect(sheet.getByLabel("Connect timeout")).toHaveValue("1m30s")
  // Untouched, nothing is waiting to be saved; another field's edit saves them as they were.
  await expect(saveBar(page)).toHaveCount(0)
  await sheet.getByRole("switch", { name: "Send the PROXY header" }).click()
  await expect(saveBar(page)).toContainText("1 unsaved change")
  await saveBar(page).getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("bastion saved and reloaded")).toBeVisible()
  const spec = bodies[0].spec as Record<string, unknown>
  expect([spec.timeout, spec.connectTimeout]).toEqual([3600, 90])
})

test("a stream of both protocols counts as TCP and as UDP", async ({ page }) => {
  await mockProxy(page, { included: true })
  const dns = {
    ...streamEntry({
      name: "dns",
      listen: 53,
      protocol: "both",
      upstream: "10.0.0.53:53",
      allowFrom: ["10.0.0.0/8"],
    }),
    udpMode: "request",
    open: false,
  }
  await listing(page, { streams: [dns, bastion] })
  await page.goto("/proxy/streams")
  const strip = page.locator("[data-slot='panel-toolbar']")
  await expect(strip.getByRole("button", { name: /^TCP/ })).toHaveText("TCP 2")
  await expect(strip.getByRole("button", { name: /^UDP/ })).toHaveText("UDP 1")
  const card = page.locator("[data-slot='choice-row']").filter({ hasText: "dns" })
  await expect(card).toContainText("TCP+UDP")

  await page.goto("/proxy/streams/dns")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity.getByText("TCP+UDP forwarding", { exact: true })).toBeVisible()
  await expect(identity.getByText("one reply per UDP session", { exact: true })).toBeVisible()
  const sheet = await openSettings(page, "dns")
  await expect(sheet.getByRole("radio", { name: "TCP+UDP" })).toBeChecked()
  await expect(sheet.getByRole("radio", { name: "One reply" })).toBeChecked()
})

/** A stream directory the backend could not read, as it answers. */
function unreadable(route: Route) {
  return route.fulfill({
    status: 500,
    contentType: "application/json",
    body: JSON.stringify({
      error: {
        code: "stream_dir_unreadable",
        message: "open /etc/nginx/streams: permission denied",
        operation: "read",
        resource: "the stream directory",
        retryable: true,
      },
    }),
  })
}

test("an unreadable stream directory is an error to retry, not an empty list", async ({ page }) => {
  await mockProxy(page, { included: true })
  let broken = true
  await page.route("**/api/v1/proxy/streams/", (route) =>
    broken ? unreadable(route) : json(route, streamStatus({ streams: [bastion] })),
  )
  await page.goto("/proxy/streams")
  await expect(page.getByText("Could not read the stream directory")).toBeVisible()
  await expect(page.getByText("open /etc/nginx/streams: permission denied")).toBeVisible()
  await expect(page.getByText("Nothing forwarded")).toHaveCount(0)

  broken = false
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)
})

test("a refresh that fails keeps the list and says it is the last read", async ({ page }) => {
  await mockProxy(page, { included: true })
  let reads = 0
  let broken = false
  await page.route("**/api/v1/proxy/streams/", (route) => {
    if (route.request().method() === "POST") return json(route, saved({ name: "replica" }))
    reads++
    return broken ? unreadable(route) : json(route, streamStatus({ streams: [bastion] }))
  })
  await page.goto("/proxy/streams")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)

  // The save's refresh finds the directory unreadable.
  broken = true
  await page.getByRole("button", { name: "New stream" }).click()
  await fillNew(page)
  await page.getByRole("dialog").getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("The list below is from the last read")).toBeVisible()
  await expect(page.getByText("open /etc/nginx/streams: permission denied")).toBeVisible()
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(1)

  broken = false
  const before = reads
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByText("The list below is from the last read")).toHaveCount(0)
  expect(reads).toBeGreaterThan(before)
})

// With no finding for a directory it could not read, the overview said
// streams were within limits over open forwards it could not see.
test("the overview reports a failed stream read without advisory findings", async ({ page }) => {
  await mockProxy(page, { included: true })
  // Nothing else on this host has anything to say, so the list is the streams' alone.
  for (const path of ["certificates/", "proxy/vhosts", "ports"]) {
    await page.route(`**/api/v1/${path}`, (route) => json(route, []))
  }
  await page.route("**/api/v1/certificates/certbot", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "certbot_unavailable", message: "no certbot" } }),
    }),
  )
  let broken = false
  await page.route("**/api/v1/proxy/streams/", (route) =>
    broken ? unreadable(route) : json(route, streamStatus({ streams: [] })),
  )
  await page.goto("/proxy")
  await expect(
    page.getByText("No priority problems found in the completed proxy checks"),
  ).toHaveCount(0)
  broken = true
  await page.reload()
  const fact = page.locator("[data-slot='host-identity']").getByText("couldn't read streams")
  await expect(fact).toBeVisible()
  await expect(fact).toHaveAttribute("title", /permission denied/)
  await expect(page.getByRole("heading", { name: "Attention", exact: true })).toHaveCount(0)
  await page.goto("/proxy/streams")
  await expect(page.getByText("Could not read the stream directory")).toBeVisible()
  await expect(page.getByText("open /etc/nginx/streams: permission denied")).toBeVisible()
})

test("the TCP+UDP form fits a phone, errors and all", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  await sheet.getByRole("radio", { name: "TCP+UDP" }).click()
  await sheet.getByLabel("Idle timeout").fill("forever")
  await sheet.getByLabel("Connect timeout").fill("2d")
  await expect(sheet.getByRole("alert")).toHaveCount(2)
  await expect(sheet).toBeInViewport({ ratio: 1 })
  expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
  // Every protocol is reachable from the keyboard.
  await sheet.getByRole("radio", { name: "TCP+UDP" }).focus()
  await page.keyboard.press("ArrowLeft")
  await expect(sheet.getByRole("radio", { name: "UDP", exact: true })).toBeFocused()
})

test.describe("Stream access by touch", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 800 } })

  for (const width of [320, 390]) {
    test(`the list shows public access beside a failed listener at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 770 })
      await mockProxy(page, { included: true })
      const limited = heldStream({
        name: "except-db",
        listen: 5431,
        protocol: "tcp",
        upstream: "10.0.0.5:5432",
        rules: [{ action: "deny", source: "10.0.0.21" }],
      })
      await listing(page, { streams: [...carrying, limited] })
      await page.goto("/proxy/streams")
      const cards = page.getByRole("list", { name: "Streams" }).locator("[data-slot=choice-row]")
      for (const size of ["100%", "200%"]) {
        await page.evaluate((value) => (document.documentElement.style.fontSize = value), size)
        for (const [name, scope] of [
          ["minecraft", "Open to anyone"],
          ["except-db", "Open with exceptions"],
        ]) {
          const card = cards.filter({ hasText: name })
          await card.evaluate((row) => row.scrollIntoView({ block: "center" }))
          await expectTextFits(card.getByText(name, { exact: true }))
          await expectTextFits(card.getByText(scope, { exact: true }))
          await expectTextFits(card.getByText("not listening", { exact: true }))
          await expectPressBoxes(card.getByRole("button", { name: `More actions for ${name}` }))
        }
      }
    })
  }

  for (const kind of ["New stream", "Settings"]) {
    test(`${kind} keeps the source readable when reordering access rules`, async ({ page }) => {
      await mockProxy(page, { included: true })
      if (kind === "Settings") {
        await listing(page, { streams: [bastion] })
        await openSettings(page, "bastion")
      } else {
        await page.goto("/proxy/streams")
        await page.getByRole("button", { name: "New stream" }).tap()
      }
      const access = page.getByRole("group", { name: "Who may connect" })
      await access.getByRole("button", { name: "Tailnet" }).tap()
      const first = access.getByRole("listitem").first()
      const source = first.getByRole("textbox", { name: "Rule 1 source" })
      const address = "2001:db8:abcd:1234::/64"
      await source.fill(address)
      await first.evaluate((row) => row.scrollIntoView({ block: "center" }))
      await risen(page)
      // The page can fit while the source itself has room for only one digit.
      expect(
        await source.evaluate((input) => input.scrollWidth - input.clientWidth),
      ).toBeLessThanOrEqual(1)
      await expectPressBoxes(first.locator("button:enabled, input"))
      await first.getByRole("radio", { name: "Deny" }).tap()
      await first.getByRole("button", { name: "Move down" }).tap()
      const second = access.getByRole("listitem").nth(1)
      await expect(second.getByRole("textbox", { name: "Rule 2 source" })).toHaveValue(address)
      await expect(second.getByRole("radio", { name: "Deny" })).toBeChecked()
      await expect(first.getByRole("radio", { name: "Allow" })).toBeChecked()

      await page.setViewportSize({ width: 1280, height: 800 })
      await expect
        .poll(() =>
          first.evaluate((row) => {
            const source = row.querySelector("input")!.getBoundingClientRect()
            const choice = row.querySelector("button")!.getBoundingClientRect()
            return Math.abs(source.y + source.height / 2 - choice.y - choice.height / 2)
          }),
        )
        .toBeLessThan(1)
    })
  }
})

/** A running job as POST /packages/install answers it. */
const installJob = {
  id: "job-1",
  kind: "packages.install",
  title: "Installing libnginx-mod-stream",
  target: "libnginx-mod-stream",
  status: "running",
  exitCode: 0,
  startedAt: new Date().toISOString(),
  lines: 0,
}

test("install posts the module's package, streams the job, and the next step opens", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  let installed = false
  await page.route("**/api/v1/proxy/streams/", (route) =>
    route.request().method() === "GET"
      ? json(
          route,
          streamStatus({
            included: false,
            module: installed ? { state: "loaded", usable: true } : moduleNotInstalled,
          }),
        )
      : route.fallback(),
  )
  const bodies: unknown[] = []
  await page.route("**/api/v1/packages/install", (route) => {
    bodies.push(route.request().postDataJSON())
    return json(route, installJob)
  })
  await page.routeWebSocket("**/api/v1/jobs/job-1/stream**", (socket) => {
    socket.send(
      JSON.stringify({
        type: "output",
        data: [
          {
            seq: 1,
            stream: "stdout",
            text: "Setting up libnginx-mod-stream (1.26.3-2ubuntu1.2) ...",
            at: "",
          },
        ],
      }),
    )
    installed = true
    socket.send(
      JSON.stringify({
        type: "job",
        data: { ...installJob, status: "succeeded", endedAt: new Date().toISOString(), lines: 1 },
      }),
    )
  })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "Install libnginx-mod-stream" }).click()

  expect(bodies).toEqual([{ packages: ["libnginx-mod-stream"] }])
  await expect(page.getByText("Installing libnginx-mod-stream").first()).toBeVisible()
  await expect(page.getByText(/Setting up libnginx-mod-stream/)).toBeVisible()
  // The job's end reads the listing again: the module is in, and the
  // include is the step with the button now.
  const steps = page.getByRole("list", { name: "Before a stream can forward" })
  await expect(steps.getByText("loaded", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible()
  await expect(page.getByText("nginx is not reading these yet")).toBeVisible()
})

/** The listing, whose module is in once `installed()` says so. */
async function installListing(page: Page, installed: () => boolean) {
  await page.route("**/api/v1/proxy/streams/", (route) =>
    route.request().method() === "GET"
      ? json(
          route,
          streamStatus({
            included: false,
            module: installed() ? { state: "loaded", usable: true } : moduleNotInstalled,
          }),
        )
      : route.fallback(),
  )
}

/** An install finished earlier on the Packages page. */
const htopJob = {
  ...installJob,
  id: "job-0",
  title: "Installing htop",
  target: "htop",
  status: "succeeded",
  endedAt: new Date().toISOString(),
  lines: 1,
}

test("a page opened while the module installs shows that install and starts no second one", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: false })
  let installed = false
  await installListing(page, () => installed)
  await page.route("**/api/v1/jobs/", (route) =>
    json(route, [installed ? { ...installJob, status: "succeeded" } : installJob, htopJob]),
  )
  await page.route("**/api/v1/jobs/job-1", (route) =>
    json(route, {
      job: installJob,
      lines: [
        { seq: 1, stream: "stdout", text: "Unpacking libnginx-mod-stream (1.26.3) ...", at: "" },
      ],
    }),
  )
  let finish = () => {}
  await page.routeWebSocket("**/api/v1/jobs/job-1/stream**", (socket) => {
    finish = () => {
      installed = true
      socket.send(
        JSON.stringify({
          type: "job",
          data: { ...installJob, status: "succeeded", endedAt: new Date().toISOString(), lines: 1 },
        }),
      )
    }
  })
  let posted = 0
  await page.route("**/api/v1/packages/install", (route) => {
    posted++
    return json(route, installJob)
  })
  await page.goto("/proxy/streams")

  // The install already running is on screen, and the button waits for it.
  await expect(page.getByText(/Unpacking libnginx-mod-stream/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Installing libnginx-mod-stream…" })).toBeDisabled()
  // A phone's console head is one row, and the tag is left off it so the
  // job's name has the room: whole, beside its state and Stop.
  await expect(page.getByText("Keeps running if you leave", { exact: true })).toBeHidden()
  const head = page
    .locator("[data-slot=pane]", {
      has: page.getByRole("log", { name: "Installing libnginx-mod-stream" }),
    })
    .locator("[data-slot=pane-header]")
  const name = head.getByText("Installing libnginx-mod-stream", { exact: true })
  await expect(name).toBeVisible()
  await expect(head.getByRole("button", { name: "Stop" })).toBeVisible()
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  const row = (await name.boundingBox())!
  const stop = (await head.getByRole("button", { name: "Stop" }).boundingBox())!
  expect(Math.abs(row.y + row.height / 2 - (stop.y + stop.height / 2))).toBeLessThanOrEqual(1)
  // The recent list the console names is beside the button.
  const steps = page.getByRole("list", { name: "Before a stream can forward" })
  await expect(steps.getByRole("button", { name: "htop", exact: true })).toBeVisible()
  await expect(
    steps.getByRole("button", { name: "libnginx-mod-stream", exact: true }),
  ).toBeVisible()
  const pageFrame = page.locator("[data-slot='page']")
  expect(
    await pageFrame.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true)
  if (process.env.JD_SHOTS) await page.screenshot({ path: process.env.JD_SHOTS, fullPage: true })

  finish()
  await expect(steps.getByText("loaded", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible()
  expect(posted).toBe(0)
})

test("an install that ends while another run is on screen still holds the button, then reads the listing", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  let installed = false
  await installListing(page, () => installed)
  await page.route("**/api/v1/jobs/", (route) =>
    json(route, [installed ? { ...installJob, status: "succeeded" } : installJob, htopJob]),
  )
  await page.route("**/api/v1/jobs/job-1", (route) => json(route, { job: installJob, lines: [] }))
  await page.route("**/api/v1/jobs/job-0", (route) =>
    json(route, {
      job: htopJob,
      lines: [{ seq: 1, stream: "stdout", text: "Setting up htop (3.3.0-4) ...", at: "" }],
    }),
  )
  await page.routeWebSocket("**/api/v1/jobs/job-1/stream**", () => {})
  await page.goto("/proxy/streams")
  const steps = page.getByRole("list", { name: "Before a stream can forward" })
  await expect(page.getByRole("button", { name: "Installing libnginx-mod-stream…" })).toBeDisabled()

  // Reading an earlier run from the list does not free the button for a second install.
  await steps.getByRole("button", { name: "htop", exact: true }).click()
  await expect(page.getByText(/Setting up htop/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Installing libnginx-mod-stream…" })).toBeDisabled()

  // Its end, seen only in the list, reads the listing again: the module is in.
  installed = true
  await expect(steps.getByText("loaded", { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(/Setting up htop/)).toBeVisible()
})

test("an install that cannot start says why and offers it again", async ({ page }) => {
  await mockProxy(page, { included: false })
  await listing(page, { included: false, module: moduleNotInstalled })
  await page.route("**/api/v1/packages/install", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "not_installed", message: "no supported package manager on this host" },
      }),
    }),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "Install libnginx-mod-stream" }).click()
  await expect(page.getByText("Could not start installing libnginx-mod-stream")).toBeVisible()
  await expect(page.getByRole("button", { name: "Install libnginx-mod-stream" })).toBeEnabled()
})

test("an outage from a stream block without the module offers the install in the notice", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await listing(page, { included: true, module: moduleNotInstalled, streams: [bastion] })
  await page.goto("/proxy/streams")
  await expect(page.getByText("nginx.conf has a stream block this nginx cannot read")).toBeVisible()
  await expect(page.getByRole("button", { name: "Install libnginx-mod-stream" })).toBeVisible()
})

/** Captures what the connect posts, and answers it. */
async function onConnect(page: Page, answer: (route: Route) => Promise<void> | void) {
  const bodies: Record<string, unknown>[] = []
  await page.route("**/api/v1/proxy/streams/include", (route) => {
    bodies.push(route.request().postDataJSON())
    return answer(route)
  })
  return bodies
}

test("connect shows the new file, posts the plan it showed, and the notice goes", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  let connected = false
  await page.route("**/api/v1/proxy/streams/", (route) =>
    route.request().method() === "GET"
      ? json(
          route,
          streamStatus({
            included: connected,
            connection: connected ? { mode: "dropin", path: dropInPath } : undefined,
            streams: [{ ...bastion, state: connected ? "live" : "not-read" }],
          }),
        )
      : route.fallback(),
  )
  await page.route("**/api/v1/proxy/streams/include/plan", (route) =>
    json(route, includePlan({ streams: ["bastion"] })),
  )
  const bodies = await onConnect(page, (route) => {
    connected = true
    return json(route, {
      mode: "dropin",
      path: dropInPath,
      validation: { valid: true, output: "", command: "nginx -t", diagnostics: [], warnings: 0 },
      streams: 1,
      reloaded: true,
      warnings: [],
    })
  })
  await page.goto("/proxy/streams")
  const steps = page.getByRole("list", { name: "Before a stream can forward" })
  await expect(steps.getByText("built in")).toHaveCount(0)
  await expect(steps.getByText("loaded", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Connect", exact: true }).click()

  const sheet = page.getByRole("dialog")
  await expect(sheet.getByText("Connect the stream directory")).toBeVisible()
  await expect(sheet.getByText("a new file")).toBeVisible()
  await expect(sheet.getByText(dropInPath)).toBeVisible()
  await expect(
    sheet.getByText(/^Creates zz-just-dashboard-stream\.conf in \/etc\/nginx\/modules-enabled\./),
  ).toBeVisible()
  await expect(
    sheet.getByText("The stream here starts forwarding once the test passes."),
  ).toBeVisible()
  // A new file has no before to compare with.
  await expect(sheet.getByRole("radio", { name: "Before" })).toHaveCount(0)
  await expect(sheet.locator(".monaco-editor .view-lines")).toContainText("stream {", {
    timeout: 20_000,
  })
  await sheet.getByRole("button", { name: "Connect", exact: true }).click()

  await expect(page.getByText("Stream directory connected", { exact: true })).toBeVisible()
  expect(bodies).toEqual([{ mode: "dropin", path: dropInPath, reload: true }])
  await expect(sheet).toHaveCount(0)
  await expect(page.getByText("nginx is not reading these yet")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "New stream" })).toBeVisible()
  await expect(
    page.locator("[data-slot='choice-row']").getByText("live", { exact: true }),
  ).toBeVisible()
})

test("an edit to nginx.conf shows before and after, and can wait for the next reload", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  const before = "user nginx;\nevents {}\nhttp {}\n"
  const block =
    "# Just Dashboard: streams begin.\nstream {\n    include /etc/nginx/streams/*.conf;\n}\n# Just Dashboard: streams end."
  await page.route("**/api/v1/proxy/streams/include/plan", (route) =>
    json(
      route,
      includePlan({
        mode: "nginx.conf",
        path: "/etc/nginx/nginx.conf",
        exists: true,
        reason: "no-directory",
        keepsCopy: true,
        before,
        after: `${before}\n${block}\n`,
        added: block,
        line: 5,
      }),
    ),
  )
  const bodies = await onConnect(page, (route) =>
    json(route, {
      mode: "nginx.conf",
      path: "/etc/nginx/nginx.conf",
      backup: "/etc/nginx/nginx.conf.jd-stream-1759000000.bak",
      validation: { valid: true, output: "", command: "nginx -t", diagnostics: [], warnings: 0 },
      streams: 0,
      reloaded: false,
      warnings: [],
    }),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByText("an edit to nginx.conf")).toBeVisible()
  await expect(
    sheet.getByText(
      /it includes no directory at its top level where a file of its own could go\. The file as it is now is kept beside it\./,
    ),
  ).toBeVisible()
  const lines = sheet.locator(".monaco-editor .view-lines")
  await expect(lines).toContainText("streams begin", { timeout: 20_000 })
  await sheet.getByRole("radio", { name: "Before" }).click()
  await expect(lines).not.toContainText("streams begin")
  await expect(lines).toContainText("user nginx;")

  await sheet.getByRole("switch", { name: "Reload nginx after" }).click()
  await expect(
    sheet.getByText("Written and tested now; nginx reads the directory at its next reload."),
  ).toBeVisible()
  await sheet.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(page.getByText("Stream directory connected, not reloaded")).toBeVisible()
  await expect(
    page.getByText(/kept as \/etc\/nginx\/nginx\.conf\.jd-stream-1759000000\.bak/),
  ).toBeVisible()
  expect(bodies[0]).toEqual({ mode: "nginx.conf", path: "/etc/nginx/nginx.conf", reload: false })
})

test("an edit to nginx.conf gives the plan's own reason, and no copy nginx would read", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  const before =
    "include /etc/nginx/modules-enabled/*.conf;\nload_module modules/ngx_stream_js_module.so;\nevents {}\n"
  const block =
    "# Just Dashboard: streams begin.\nstream {\n    include /etc/nginx/streams/*.conf;\n}\n# Just Dashboard: streams end."
  const noCopy =
    "No copy of /etc/nginx/nginx.conf is kept beside it: an include in the configuration would read the copy as configuration."
  await page.route("**/api/v1/proxy/streams/include/plan", (route) =>
    json(
      route,
      includePlan({
        mode: "nginx.conf",
        path: "/etc/nginx/nginx.conf",
        exists: true,
        reason: "load-module-after",
        dropIn: dropInPath,
        keepsCopy: false,
        before,
        after: `${before}\n${block}\n`,
        added: block,
        line: 5,
        warnings: [noCopy],
      }),
    ),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const sheet = page.getByRole("dialog")
  await expect(
    sheet.getByText(
      /after every module it loads: it includes \/etc\/nginx\/modules-enabled at its top level, but a module is loaded after that directory, and nginx refuses a module loaded after a stream block\.$/,
    ),
  ).toBeVisible()
  await expect(sheet.getByText(/includes no directory/)).toHaveCount(0)
  await expect(sheet.getByText(/kept beside it\./)).toHaveCount(0)
  await expect(sheet.getByText(noCopy)).toBeVisible()
})

test("a stream whose port is taken keeps the connect from being made", async ({ page }) => {
  await mockProxy(page, { included: false })
  await page.route("**/api/v1/proxy/streams/include/plan", (route) =>
    json(
      route,
      includePlan({
        streams: ["bastion"],
        conflicts: ["bastion: port 2222/tcp is already in use by sshd (pid 900)"],
      }),
    ),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByText("nginx could not bind every stream")).toBeVisible()
  await expect(
    sheet.getByText("bastion: port 2222/tcp is already in use by sshd (pid 900)"),
  ).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Connect", exact: true })).toBeDisabled()
})

test("a connect nginx's test refuses says so in the sheet and changes nothing", async ({
  page,
}) => {
  await mockProxy(page, { included: false })
  await onConnect(page, (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "invalid_config",
          message:
            'nginx: [emerg] "load_module" directive is specified too late in /etc/nginx/nginx.conf:4',
        },
      }),
    }),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const sheet = page.getByRole("dialog")
  await sheet.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(sheet.getByText("nginx’s test refused it, so nothing changed")).toBeVisible()
  await expect(sheet.getByText(/specified too late/).first()).toBeVisible()
  await expect(page.getByText("Not connected")).toBeVisible()
  await expect(sheet).toBeVisible()
})

test("a plan that cannot be made reads as the reason", async ({ page }) => {
  await mockProxy(page, { included: false })
  await page.route("**/api/v1/proxy/streams/include/plan", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "stream_block_elsewhere",
          message:
            "nginx's stream block is in /opt/streams.conf, which the dashboard does not write; add `include /etc/nginx/streams/*.conf;` inside it by hand",
          operation: "work out",
          resource: "the change",
        },
      }),
    }),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByText("Could not work out the change")).toBeVisible()
  await expect(sheet.getByText(/stream block is in \/opt\/streams\.conf/)).toBeVisible()
  await expect(sheet.getByRole("button", { name: "Connect", exact: true })).toBeDisabled()
})

test("the include can still be added by hand, and copied", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await mockProxy(page, { included: false })
  await page.goto("/proxy/streams")
  await page.getByText("Or add it by hand").click()
  await expect(page.getByText(/At the top level of nginx\.conf, beside the/)).toBeVisible()
  await page.getByRole("button", { name: "Copy" }).click()
  await expect(page.getByText("Include copied")).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "stream {\n    include /etc/nginx/streams/*.conf;\n}",
  )
})

test("with a stream block already there, the include goes inside it", async ({ page }) => {
  await mockProxy(page, { included: false })
  await listing(page, {
    included: false,
    streamBlock: "/etc/nginx/nginx.conf",
    snippet: "include /etc/nginx/streams/*.conf;",
  })
  await page.goto("/proxy/streams")
  await page.getByText("Or add it by hand").click()
  await expect(page.getByText(/Inside the stream block in/)).toBeVisible()
  await expect(page.getByText("include /etc/nginx/streams/*.conf;", { exact: true })).toBeVisible()
})

test("a read-only account reads the steps without a button to press", async ({ page }) => {
  await mockProxy(page, { included: false })
  await listing(page, { included: false, module: moduleNotInstalled })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/streams")
  await expect(page.getByText("This nginx cannot forward streams yet")).toBeVisible()
  await expect(page.getByText(/Install libnginx-mod-stream, the package/)).toBeVisible()
  await expect(page.getByRole("button", { name: /Install/ })).toHaveCount(0)

  await listing(page, { included: false })
  await page.reload()
  await expect(page.getByText("nginx is not reading these yet")).toBeVisible()
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0)
  // The manual include is theirs to read, without a fold.
  await expect(page.getByText(/At the top level of nginx\.conf/)).toBeVisible()
})

test("disconnect takes out only the dashboard's include, and says what stops", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, {
    included: true,
    connection: { mode: "dropin", path: dropInPath },
    streams: [bastion],
  })
  const bodies: unknown[] = []
  await page.route("**/api/v1/proxy/streams/include/remove", (route) => {
    bodies.push(route.request().postDataJSON())
    return json(route, {
      mode: "dropin",
      path: dropInPath,
      validation: { valid: true, output: "", command: "nginx -t", diagnostics: [], warnings: 0 },
      streams: 1,
      reloaded: false,
      reloadError: "nginx: [alert] kill(1234, 1) failed",
      warnings: [],
    })
  })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "More stream directory actions" }).click()
  await page.getByRole("menuitem", { name: "Disconnect" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("its stream stops forwarding as soon as it reloads")
  await expect(dialog).toContainText(`It removes ${dropInPath}, the file the dashboard added.`)
  await dialog.getByRole("button", { name: "Disconnect and reload" }).click()
  expect(bodies).toEqual([{ reload: true }])
  await expect(page.getByText("nginx did not reload")).toBeVisible()
})

test("an include written by hand has no disconnect", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, { included: true, streams: [bastion] })
  await page.goto("/proxy/streams")
  await expect(page.getByRole("button", { name: "New stream" })).toBeVisible()
  await expect(page.getByRole("button", { name: "More stream directory actions" })).toHaveCount(0)
})

test("the steps and the connect sheet fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: false })
  await page.route("**/api/v1/proxy/streams/include/plan", (route) =>
    json(
      route,
      includePlan({
        streams: ["bastion"],
        conflicts: ["bastion: port 2222/tcp is already in use by sshd (pid 900)"],
      }),
    ),
  )
  await page.goto("/proxy/streams")
  await page.getByText("Or add it by hand").click()
  const pageFrame = page.locator("[data-slot='page']")
  expect(
    await pageFrame.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true)
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByText("nginx could not bind every stream")).toBeVisible()
  await expect(sheet).toBeInViewport({ ratio: 1 })
  expect(await sheet.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  )
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)
})

// Every card said "configured" while nginx had failed to bind half of them.
// Each now says what nginx does with it, and why where it is not live.
const restricted = { protocol: "tcp" as const, allowFrom: ["10.0.0.0/8"] }
const stateShowcase = [
  streamEntry({ ...restricted, name: "db", listen: 5432, upstream: "10.0.0.5:5432" }),
  heldStream({ ...restricted, name: "cache", listen: 6379, upstream: "10.0.0.9:6379" }),
  streamEntry({
    ...restricted,
    name: "web",
    listen: 8080,
    upstream: "10.0.0.7:80",
    state: "not-listening",
    stateReason:
      "Port 8080/tcp is also where the site app.example.com listens. nginx cannot bind it for both, so every reload fails until one of them moves.",
    blocker: {
      port: 8080,
      proto: "tcp",
      kind: "site",
      name: "app.example.com",
      site: "app.example.com",
    },
  }),
  streamEntry({
    ...restricted,
    name: "zz-copy",
    listen: 5432,
    upstream: "10.0.0.6:5432",
    state: "shadowed",
    stateReason:
      "Port 5432/tcp is taken first by the stream db, so nginx gives that stream every connection there and ignores this one's listen.",
    blocker: { port: 5432, proto: "tcp", kind: "stream", name: "db" },
  }),
  streamEntry({
    ...restricted,
    name: "quiet",
    listen: 7100,
    upstream: "10.0.0.8:7100",
    state: "not-listening",
    stateReason:
      "nginx holds no socket for port 7100/tcp: it last loaded its configuration before this file changed.",
  }),
]

test("at 200% text every stream still opens by name beside its state and menu", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await listing(page, { streams: stateShowcase })
  await page.goto("/proxy/streams")
  await page.addStyleTag({ content: "html{font-size:32px !important}" })
  const rows = page.getByRole("list", { name: "Streams" }).locator("[data-slot=choice-row]")
  await expect(rows).toHaveCount(stateShowcase.length)
  await risen(page)
  for (const name of ["cache", "web", "quiet", "zz-copy", "db"]) {
    const open = { name: `Open ${name}`, exact: true }
    const row = rows.filter({ has: page.getByRole("link", open) })
    const link = row.getByRole("link", open)
    await row.scrollIntoViewIfNeeded()
    await expect(link).toBeInViewport({ ratio: 1 })
    await expectTextFits(rows.getByText(name, { exact: true }))
    await expect(rows.getByRole("button", { name: `More actions for ${name}` })).toBeInViewport({
      ratio: 1,
    })
    await link.click({ trial: true })
    await link.focus()
    await expect(link).toBeFocused()
  }
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/proxy\/streams\/db$/)
  await page.goBack()
  await rows.getByRole("link", { name: "Open cache" }).click()
  await expect(page).toHaveURL(/\/proxy\/streams\/cache$/)
})

test.describe("new stream on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test("the service picker opens first and the preset and access help keep their own targets", async ({
    page,
  }) => {
    await mockProxy(page, { included: true })
    await page.route("**/api/v1/exposure", (route) => json(route, { client: "203.0.113.10" }))
    await page.goto("/proxy/streams")
    const open = page.getByRole("button", { name: "New stream" })
    await open.click()
    const sheet = page.getByRole("dialog")
    await expect(sheet.getByLabel("Service preset")).toBeFocused()
    await expect(page.getByRole("tooltip")).toHaveCount(0)
    const quick = sheet.getByRole("button", { name: "My address" })
    await quick.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await expectPressBox(quick)
    const help = sheet
      .getByText("Who may connect", { exact: true })
      .locator("xpath=..")
      .getByRole("button", { name: "What this setting does" })
    await expectPressBox(help)
    await page.keyboard.press("Escape")
    await expect(sheet).toBeHidden()
    await expect(open).toBeFocused()
  })
})

test("TCP-only settings survive a transport change until deliberately resolved", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const bodies = await onSave(page, (route) => json(route, saved({ name: "replica" })))
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  const encrypt = sheet.getByRole("switch", { name: "Encrypt to the backend" })
  await encrypt.click()
  const tcp = sheet.getByRole("radio", { name: "TCP", exact: true })
  const udp = sheet.getByRole("radio", { name: "UDP", exact: true })
  await tcp.press("ArrowRight")
  await expect(udp).toBeChecked()
  await expect(sheet.getByText("This draft uses TCP-only settings")).toBeVisible()
  await expect(sheet.getByText(/Switch back to TCP .*TLS to the backend/)).toBeVisible()
  // A retained option must remain visible and operable so it can be turned
  // off here, without switching the transport back to TCP.
  await expect(encrypt).toBeChecked()
  await expect(encrypt).toBeEnabled()
  await encrypt.click({ trial: true })
  const save = sheet.getByRole("button", { name: "Save and reload" })
  await expect(save).toBeDisabled()
  await expect(sheet.getByLabel("Forward to")).toHaveValue("10.0.0.5:5432")
  await udp.press("ArrowLeft")
  await expect(tcp).toBeChecked()
  await expect(encrypt).toBeChecked()
  await expect(save).toBeEnabled()
  await save.click()
  await expect.poll(() => bodies.length).toBe(1)
  expect(bodies[0].spec).toMatchObject({
    protocol: "tcp",
    upstreamTls: true,
    upstream: "10.0.0.5:5432",
  })
  expect(bodies[0].spec).not.toHaveProperty("udpMode")
})

test("each stream says what nginx does with it, worst first, with where to look", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await listing(page, { streams: stateShowcase })
  await page.goto("/proxy/streams")

  const cards = page.getByRole("list", { name: "Streams" }).locator("[data-slot='choice-row']")
  // Two stop every reload on the host, then one that forwards nothing, one
  // another stream shadows, and the one that is fine.
  await expect(cards).toHaveCount(5)
  // The press is an empty link laid over the title, so the name is the
  // title's own words beside it.
  const names = await cards.evaluateAll((rows) =>
    rows.map((row) =>
      row.querySelector("[data-slot=choice-press]")?.previousElementSibling?.textContent?.trim(),
    ),
  )
  expect(names).toEqual(["cache", "web", "quiet", "zz-copy", "db"])

  // The Live tile's count is the identity line's verdict, and a press of it
  // narrows the list to what it counts.
  const verdict = page.locator("[data-slot='host-identity']").getByRole("button", {
    name: "2 stop every reload",
  })
  await expect(verdict).toBeVisible()
  await verdict.click()
  await expect(cards).toHaveCount(4)
  await verdict.click()
  await expect(cards).toHaveCount(5)

  // The filter includes every inactive route. The warning only names the
  // conflicts that actually stop a reload, each linked to its repair.
  await expect(page.getByText("nginx cannot reload while these ports are in use")).toBeVisible()
  for (const name of ["cache", "web"]) {
    await expect(page.getByRole("link", { name, exact: true })).toHaveAttribute(
      "href",
      `/proxy/streams/${name}`,
    )
  }
  for (const name of ["quiet", "zz-copy", "db"]) {
    await expect(page.getByRole("link", { name, exact: true })).toHaveCount(0)
  }

  // Each row is one line: the state, and why as its tooltip.
  const cache = cards.filter({ hasText: "cache" })
  await expect(cache.getByText("not listening", { exact: true })).toBeVisible()
  const db = cards.filter({ hasText: /^db/ })
  await expect(db.getByText("live", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "More actions for db" }).click()
  await expect(page.getByRole("menuitem", { name: "Re-check" })).toHaveCount(0)
  await page.keyboard.press("Escape")

  // Why, and where to look, is said on the stream's page.
  await cache.getByRole("link", { name: "Open cache" }).click()
  await expect(
    page.getByText(/is held by postgres \(pid 900\), so nginx cannot bind it/),
  ).toBeVisible()
  await expect(
    page.getByText(
      "2026/09/28 03:29:05 bind() to 0.0.0.0:6379 failed (98: Address already in use)",
    ),
  ).toBeVisible()
  await expect(page.getByRole("link", { name: "See who holds it" })).toHaveAttribute(
    "href",
    "/proxy/ports",
  )
  await page.goto("/proxy/streams/web")
  await expect(page.getByRole("link", { name: "Open the site" })).toHaveAttribute(
    "href",
    "/proxy/sites/app.example.com",
  )
  await page.goto("/proxy/streams/zz-copy")
  await expect(page.getByText(/taken first by the stream db/)).toBeVisible()
  await expect(page.getByRole("link", { name: "Open db" })).toHaveAttribute(
    "href",
    "/proxy/streams/db",
  )
})

test("the chips filter the list and keep the one chosen", async ({ page }) => {
  await mockProxy(page, { included: true })
  await listing(page, { streams: stateShowcase })
  await page.goto("/proxy/streams")

  // A chip no stream is under is hidden.
  const strip = page.locator("[data-slot='panel-toolbar']")
  await expect(strip.getByRole("button")).toHaveText([
    "All 5",
    "TCP 5",
    "Restricted 5",
    "Not live 4",
  ])
  await strip.getByRole("button", { name: /^Not live/ }).click()
  const cards = page.getByRole("list", { name: "Streams" }).locator("[data-slot='choice-row']")
  await expect(cards).toHaveCount(4)
  await page.reload()
  await expect(cards).toHaveCount(4)

  // Only the live one is left: the chosen chip stays to say why the list is
  // empty, beside All.
  await page.route("**/api/v1/proxy/streams/", (route) =>
    route.request().method() === "GET"
      ? json(route, streamStatus({ streams: stateShowcase.slice(0, 1) }))
      : route.fallback(),
  )
  await page.reload()
  await expect(page.getByText("No stream is under this chip.")).toBeVisible()
  await expect(strip.getByRole("button", { name: /^Not live/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await strip.getByRole("button", { name: /^All/ }).click()
  await expect(cards).toHaveCount(1)
})

test("re-check reads the list again, for any account", async ({ page }) => {
  await mockProxy(page, { included: true })
  let reads = 0
  let release: () => void = () => {}
  await page.route("**/api/v1/proxy/streams/", async (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    reads++
    if (reads === 2) await new Promise<void>((resolve) => (release = resolve))
    return json(route, streamStatus({ streams: stateShowcase }))
  })
  await page.route("**/api/v1/auth/session", (route) =>
    json(route, { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }),
  )
  await page.goto("/proxy/streams/quiet")
  // A read-only account edits nothing, and may still ask again: for a
  // stream that is not live, that is the page's command.
  await expect(page.getByRole("tab", { name: "Settings" })).toHaveCount(0)
  await page.getByRole("button", { name: "Re-check" }).click()
  await expect(page.getByRole("button", { name: "Checking…" })).toBeDisabled()
  await expect.poll(() => reads).toBe(2)
  release()
  await expect(page.getByRole("button", { name: "Re-check" })).toBeEnabled()
})

test("the form says a port is taken while it is typed, with the next one free", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const previews: Record<string, unknown>[] = []
  await page.route("**/api/v1/proxy/streams/preview", (route) => {
    const body = route.request().postDataJSON()
    previews.push(body)
    const listen = body.spec.listen
    const conflict =
      listen === 6432
        ? {
            port: 6432,
            proto: "tcp",
            kind: "program",
            name: "postgres",
            pid: 900,
            suggest: 6433,
            message: "port 6432/tcp is already in use by postgres (pid 900) — 6433 is free",
          }
        : listen === 8080
          ? {
              port: 8080,
              proto: "tcp",
              kind: "site",
              name: "app.example.com",
              site: "app.example.com",
              suggest: 8081,
              message: "port 8080/tcp is already in use by the site app.example.com — 8081 is free",
            }
          : undefined
    return json(route, { content: "# Managed by Just Dashboard.\n", warnings: [], conflict })
  })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  await sheet.getByRole("textbox", { name: "Listen on", exact: true }).fill("6432")

  const refusal = sheet.getByRole("alert")
  await expect(refusal).toContainText("already in use by postgres (pid 900) — 6433 is free")
  await expect(refusal.getByRole("link", { name: "See who holds it" })).toHaveAttribute(
    "href",
    "/proxy/ports",
  )
  expect(previews.at(-1)?.previous).toBe("")
  await refusal.getByRole("button", { name: "Use 6433" }).click()
  await expect(sheet.getByRole("textbox", { name: "Listen on", exact: true })).toHaveValue("6433")
  await expect(sheet.getByRole("alert")).toHaveCount(0)

  await sheet.getByRole("textbox", { name: "Listen on", exact: true }).fill("8080")
  await expect(
    sheet.getByRole("alert").getByRole("link", { name: "Open the site" }),
  ).toHaveAttribute("href", "/proxy/sites/app.example.com")
})

test("a save nginx could not bind is refused on the field and changes nothing", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  const message =
    "nginx could not bind port 6432/tcp when it reloaded: bind() to 0.0.0.0:6432 failed (98: Address in use) — it is held by postgres (pid 900); the stream was put back as it was — 6433 is free"
  await onSave(page, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "port_in_use", message, field: "spec.listen" } }),
    }),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  const sheet = await fillNew(page)
  await sheet.getByRole("button", { name: "Save and reload" }).click()
  await expect(sheet.getByRole("alert")).toContainText("the stream was put back as it was")
  await expect(page.getByText("Not saved", { exact: true })).toBeVisible()
  await expect(sheet).toBeVisible()
})

test("a save says listening only when nginx held the port, and offers to ask again when not", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  let answer = saved({ name: "replica", listening: true })
  await onSave(page, (route) => json(route, answer))
  let reads = 0
  await page.route("**/api/v1/proxy/streams/", (route) => {
    if (route.request().method() !== "GET") return route.fallback()
    reads++
    return json(route, streamStatus())
  })
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "New stream" }).click()
  await (await fillNew(page)).getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("replica saved and listening")).toBeVisible()

  answer = saved({
    name: "replica",
    listening: false,
    listenNote: "nginx had not taken the reload up 3s after it was sent.",
  })
  await page.getByRole("button", { name: "New stream" }).click()
  await (await fillNew(page)).getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("replica saved, not listening yet")).toBeVisible()
  await expect(
    page.getByText("nginx had not taken the reload up 3s after it was sent."),
  ).toBeVisible()
  const before = reads
  await page.getByRole("button", { name: "Re-check" }).click()
  await expect.poll(() => reads).toBeGreaterThan(before)

  // Nobody could watch: saved and reloaded, and why it could not be told.
  answer = saved({
    name: "replica",
    listenNote:
      "Whether nginx took it up could not be checked: no running nginx reads /etc/nginx/nginx.conf.",
  })
  await page.getByRole("button", { name: "New stream" }).click()
  await (await fillNew(page)).getByRole("button", { name: "Save and reload" }).click()
  await expect(page.getByText("replica saved and reloaded")).toBeVisible()
  await expect(page.getByText(/could not be checked: no running nginx reads/)).toBeVisible()
})

test("the states fit a phone, bind errors and all", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await listing(page, { streams: stateShowcase })
  await page.goto("/proxy/streams")
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(5)
  expect(
    await page
      .locator("[data-slot='page']")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true)
  await page.goto("/proxy/streams/cache")
  await expect(page.getByText(/bind\(\) to 0\.0\.0\.0:6379 failed/)).toBeVisible()
  expect(
    await page
      .locator("[data-slot='page']")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true)
})

test("a TCP stream traces its connection path on the Network page", async ({ page }) => {
  await mockProxy(page, { included: true })
  const udp = streamEntry({ name: "dns", listen: 5353, protocol: "udp", upstream: "10.0.0.53:53" })
  await listing(page, { streams: [bastion, udp] })
  await page.route("**/api/v1/network/investigate/sources", (route) =>
    json(route, { containers: [] }),
  )
  await page.goto("/proxy/streams")
  await page.getByRole("button", { name: "More actions for dns" }).click()
  await expect(page.getByRole("menuitem", { name: "Trace in Network" })).toHaveCount(0)
  await page.keyboard.press("Escape")

  await page.getByRole("button", { name: "More actions for bastion" }).click()
  await page.getByRole("menuitem", { name: "Trace in Network" }).click()
  // The investigator's address lands on its tool in the workbench, tuple intact.
  await expect(page).toHaveURL(
    /\/network\/tools\?tool=path&target=127\.0\.0\.1&port=2222&protocol=tcp&family=inet&measure=1$/,
  )
  await expect(page.getByLabel("Destination", { exact: true })).toHaveValue("127.0.0.1")
  await expect(page.getByLabel("Port", { exact: true })).toHaveValue("2222")
})

/*
 * The overhaul (0.8.7): the list opens on its identity line and a picture
 * rather than four tiles, a stream is a one-line row that opens its own page,
 * and that page holds what the traffic sheet and the edit form did.
 */

const viewer = { ...user, capabilities: ["read"], user: { ...user.user, role: "viewer" } }

test("a late stream result stays closed until the operator opens it again on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  let calls = 0
  let finish = () => {}
  const held = new Promise<void>((resolve) => {
    finish = resolve
  })
  await page.route("**/api/v1/proxy/streams/test", async (route) => {
    calls++
    await held
    return json(route, {
      mode: "upstream",
      protocol: "tcp",
      address: "10.0.0.5:5432",
      outcome: "connected",
      ok: true,
      ms: 11,
      detail: "accepted",
      warnings: ["Review the upstream"],
    })
  })
  await page.goto("/proxy/streams")
  const menu = page.getByRole("button", { name: "More actions for minecraft" })
  const report = page.getByRole("dialog", { name: "Test of minecraft", exact: true })
  await menu.click()
  await page.getByRole("menuitem", { name: "Test", exact: true }).click()
  try {
    await expectPhoneScreen(report, "task", 390, 844)
    await expect(report.locator('[data-slot="loading-rows"]')).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(report).toHaveCount(0)
    await expect(menu).toBeFocused()
  } finally {
    finish()
  }
  await menu.click()
  const view = page.getByRole("menuitem", { name: "View test result" })
  await expect(view).toBeVisible()
  await expect(report).toHaveCount(0)
  const taken = calls
  expect(taken).toBeGreaterThan(0)
  await view.click()
  await expectPhoneScreen(report, "task", 390, 844)
  await expect(report).toContainText("Review the upstream")
  await (await expectPhoneBack(report, "Close")).click()
  await expect(menu).toBeFocused()
  expect(calls).toBe(taken)
})

for (const width of [1280, 390]) {
  test(`every row is one height whatever it holds, and a test's result moves nothing at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    await mockCarrying(page)
    await page.route("**/api/v1/proxy/streams/test", (route) =>
      json(route, {
        mode: "upstream",
        protocol: "tcp",
        address: "10.0.0.5:5432",
        outcome: "connected",
        ok: true,
        ms: 3,
        detail: "accepted",
        warnings: [],
      }),
    )
    await page.goto("/proxy/streams")
    const rows = page.getByRole("list", { name: "Streams" }).locator("[data-slot='choice-row']")
    // With traffic, without, held, paused, UDP: five kinds of row.
    await expect(rows).toHaveCount(5)
    await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
    await risen(page)
    const heights = await rows.evaluateAll((all) =>
      all.map((row) => Math.round(row.getBoundingClientRect().height)),
    )
    expect(new Set(heights).size, `row heights ${heights}`).toBe(1)

    const first = rows.first()
    const next = rows.nth(1)
    // Measured against each other: opening a menu on a phone may scroll the page.
    const box = async () => ({ first: await first.boundingBox(), next: await next.boundingBox() })
    const before = await box()
    await page.getByRole("button", { name: "More actions for minecraft" }).click()
    await page.getByRole("menuitem", { name: "Test" }).click()
    if (width >= 640) {
      await expect(first.getByText("Test passed")).toBeVisible()
      await expect(page.getByRole("dialog", { name: "Test of minecraft" })).toHaveCount(0)
    } else {
      const report = page.getByRole("dialog", { name: "Test of minecraft", exact: true })
      await expectPhoneScreen(report, "task", width, 900)
      await expect(report).toContainText("Test passed")
      await expect(report).toContainText("10.0.0.5:5432")
      await (await expectPhoneBack(report, "Close")).click()
      const menu = page.getByRole("button", { name: "More actions for minecraft" })
      await expect(menu).toBeEnabled()
      await expect(menu).toBeFocused()
    }
    await risen(page)
    const after = await box()
    expect(Math.abs(after.first!.height - before.first!.height)).toBeLessThan(1)
    expect(
      Math.abs(after.next!.y - after.first!.y - (before.next!.y - before.first!.y)),
    ).toBeLessThan(1)
    expect(
      await page
        .locator("[data-slot='page']")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true)
  })

  test(`the identity line is in one place loading and loaded at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/proxy/streams/", async (route) => {
      await held
      return json(route, { ...streamStatus({ streams: carrying }) })
    })
    await page.goto("/proxy/streams")
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity).toContainText("Reading the streams…")
    await risen(page)
    const loading = await identity.boundingBox()
    release()
    await expect(identity).toContainText("4 forwards")
    await risen(page)
    const loaded = await identity.boundingBox()
    expect(Math.abs(loaded!.y - loading!.y)).toBeLessThan(1)
    expect(Math.abs(loaded!.x - loading!.x)).toBeLessThan(1)
    // The loading line keeps the command's place, so it is as tall as the
    // line it becomes and the picture under it does not move.
    expect(Math.abs(loaded!.height - loading!.height)).toBeLessThan(1)
  })

  test(`a stream's own line is one height loading and loaded at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockProxy(page, { included: true })
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route("**/api/v1/proxy/streams/", async (route) => {
      await held
      return json(route, { ...streamStatus({ streams: carrying }) })
    })
    await page.goto("/proxy/streams/postgres-replica")
    const identity = page.locator("[data-slot='host-identity']")
    await expect(identity).toContainText("Reading postgres-replica…")
    await risen(page)
    const loading = await identity.boundingBox()
    release()
    await expect(page.getByRole("region", { name: "About postgres-replica" })).toBeVisible()
    await risen(page)
    const loaded = await identity.boundingBox()
    expect(Math.abs(loaded!.y - loading!.y)).toBeLessThan(1)
    // On a phone too: the loading line keeps a place for the state and the
    // verbs the loaded line has, so the views under it do not jump.
    expect(Math.abs(loaded!.height - loading!.height)).toBeLessThan(1)

    const heading = page.getByRole("heading", { name: "Session activity", level: 2 })
    const period = page.getByRole("radiogroup", { name: "Window" })
    await expect(heading).toBeInViewport()
    await expect(period).toBeInViewport()
    const title = (await heading.boundingBox())!
    const choice = (await period.boundingBox())!
    expect(choice.x).toBeGreaterThan(title.x + title.width)
    expect(Math.abs(title.y + title.height / 2 - (choice.y + choice.height / 2))).toBeLessThan(2)
  })
}

for (const width of [390, 1440]) {
  test(`a database stream's exposure is visible at ${width} before opening it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockProxy(page, { included: true })
    const db = { listen: 5432, protocol: "tcp" as const, upstream: "10.0.0.5:5432" }
    await listing(page, {
      streams: [
        streamEntry({ ...db, name: "open-db" }),
        streamEntry({ ...db, name: "internal-db", listen: 5433, allowFrom: ["10.0.0.0/8"] }),
      ],
    })
    await page.goto("/proxy/streams")
    const cards = page.getByRole("list", { name: "Streams" }).locator("[data-slot=choice-row]")
    const exposed = cards.filter({ hasText: "open-db" })
    const restricted = cards.filter({ hasText: "internal-db" })
    const scope = exposed.getByText(width === 390 ? "Open to anyone" : "PostgreSQL to anyone", {
      exact: true,
    })
    await expect(scope).toBeVisible()
    await expect(scope).toHaveClass(/text-destructive/)
    await expect(
      restricted.getByText(width === 390 ? "Restricted" : "10.0.0.0/8", { exact: true }),
    ).toBeVisible()
    await expect(restricted.getByText("Open to anyone")).toHaveCount(0)
    if (width === 390) {
      // The route can be long, but never take the risk's place or clip it.
      await expect(scope).toBeInViewport({ ratio: 1 })
      await expect(exposed).toContainText("Open to anyone · 5432 → 10.0.0.5:5432")
    }
  })
}

test("the list draws the forwards: open to anyone in the warning colour, 5432 as PostgreSQL", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  await page.goto("/proxy/streams")
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("stream module loaded")
  await expect(identity).toContainText("4 forwards")
  await expect(identity).toContainText("2 open to anyone")
  await expect(identity).toContainText("1 paused")
  await expect(identity).toContainText("2,461 sessions in the hour")
  // The ports wired through nginx were a picture until 0.9.22 (#721); the rows say it.
  await expect(page.locator("[data-slot='wire-flow']")).toHaveCount(0)
  // The four that forward and the paused one: every stream is a row.
  await expect(page.locator("[data-slot='choice-row']")).toHaveCount(5)
  await expect(page.getByText("PostgreSQL to anyone").first()).toHaveClass(/text-destructive/)
  await expect(page.getByText("anyone", { exact: true }).first()).toHaveClass(/text-warning/)
  const row = page.locator("[data-slot='choice-row']").filter({ hasText: "postgres-replica" })
  await expect(row.locator("img[src='/logos/postgresql.svg']")).toHaveCount(1)
  await expect(row.getByText("142 sessions/h")).toBeVisible()
  await expect(row.getByText("5432 → 10.0.0.5:5432")).toBeVisible()
})

test("an old ?stream= link lands on the stream's page, on Settings where it could be edited", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  await page.goto("/proxy/streams?stream=postgres-replica")
  await expect(page).toHaveURL(/\/proxy\/streams\/postgres-replica\?tab=settings$/)
  await expect(page.locator("[data-slot='stream-settings']")).toBeVisible()
  // A paused one has no form to open; it lands on its Overview.
  await page.goto("/proxy/streams?stream=old-bastion")
  await expect(page).toHaveURL(/\/proxy\/streams\/old-bastion$/)

  await page.route("**/api/v1/auth/session", (route) => json(route, viewer))
  await page.goto("/proxy/streams?stream=postgres-replica")
  await expect(page).toHaveURL(/\/proxy\/streams\/postgres-replica$/)
})

test("the listening port and public access warning fit at enlarged text sizes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 770 })
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  await page.goto("/proxy/streams/postgres-replica")
  const identity = page.getByRole("region", { name: "About postgres-replica" })
  await expect(identity).toBeVisible()
  for (const size of ["100%", "150%", "200%"]) {
    await page.evaluate((value) => (document.documentElement.style.fontSize = value), size)
    await expectTextFits(identity.getByText("5432", { exact: true }))
    await expectTextFits(identity.getByText("PostgreSQL to anyone"))
  }

  // Restricted streams put the allowed network after the upstream on wider screens.
  await page.goto("/proxy/streams/private-redis")
  await page.addStyleTag({ content: "html { font-size: 200% !important }" })
  const restricted = page.getByRole("region", { name: "About private-redis" })
  await expectTextFits(restricted.getByText("from 10.0.0.0/8", { exact: true }))
})

test("a stream's page reads what it carried in words, with no tiles and no p-numbers", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  await page.goto("/proxy/streams/postgres-replica")
  await expect(page.locator("[data-slot='stat-grid']")).toHaveCount(0)
  const identity = page.locator("[data-slot='host-identity']")
  await expect(identity).toContainText("postgres-replica")
  await expect(identity).toContainText("→ 10.0.0.5:5432")
  await expect(identity.getByText("PostgreSQL to anyone")).toBeVisible()
  await expect(identity.getByText("live", { exact: true })).toBeVisible()

  const lines = page.locator("[data-slot='reading-line']")
  await expect(lines.filter({ hasText: /^Sessions/ })).toContainText("142 sessions")
  await expect(lines.filter({ hasText: /^Turned away/ })).toContainText("3 denied")
  await expect(lines.filter({ hasText: /^Not forwarded/ })).toContainText("2 not forwarded")
  await expect(lines.filter({ hasText: /^Session length/ })).toContainText("half inside 2.4 s")
  const length = lines
    .filter({ hasText: /^Session length/ })
    .getByText("9 in 10 inside 31.0 s · longest 2h 1m", { exact: true })
  await expect(length).toBeVisible()
  // The wiring picture's nginx corner, in words (#721): whether nginx reads
  // the stream, over the file it reads it from.
  const engine = lines.filter({ hasText: /^nginx/ })
  await expect(engine).toContainText("Reads it")
  await expect(engine).toContainText("/etc/nginx/streams/postgres-replica.conf")
  // The readings stand in two columns, and the detail still
  // fits its line rather than being cut.
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(() => length.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(page.locator("[data-slot='page']")).not.toContainText(/\bp(50|90|99)\b/)
  const outcome = page.getByRole("heading", { name: "How sessions ended" }).locator("../../..")
  await expect(outcome.locator("[data-slot='rank-row']")).toHaveCount(3)

  // The window is in the session, and a Day reads the day.
  const asked: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith("/postgres-replica/traffic"))
      asked.push(url.searchParams.get("window") ?? "")
  })
  await page.getByRole("radio", { name: "Day" }).click()
  await expect.poll(() => asked.at(-1)).toBe("24h")
  await expect(lines.filter({ hasText: /^Sessions/ })).toContainText("in the last day")

  // The Clients line is a way to the ranked clients, the view in the address.
  await lines.filter({ hasText: /^Clients/ }).click()
  await expect(page).toHaveURL(/\?tab=clients$/)
  const clients = page.getByRole("region", { name: "Busiest clients" })
  await expect(clients.getByRole("heading", { name: "Busiest clients", level: 2 })).toBeVisible()
  await expect(clients.getByRole("radio", { name: "Day" })).toBeChecked()
  await expect(clients.locator("[data-slot='rank-row']")).toHaveCount(3)
  await page.getByRole("tab", { name: "Connected now" }).click()
  await expect(page).toHaveURL(/\?tab=connections$/)
  await expect(page.getByText("2 TCP connections open")).toBeVisible()
  await expect(page.getByText("10.0.0.21:51234")).toBeVisible()
})

test("a client is denied from its stream's page, ahead of every other rule", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  const bodies = await onSave(page, (route) => json(route, saved({ name: "postgres-replica" })))
  await page.goto("/proxy/streams/postgres-replica?tab=clients")
  const busiest = page.locator("[data-slot='rank-row']").filter({ hasText: "10.0.0.21" })
  await busiest.getByRole("button", { name: "Deny" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Deny and reload" }).click()
  await expect.poll(() => bodies.length).toBe(1)
  const spec = bodies[0].spec as { rules?: { action: string; source: string }[] }
  expect(spec.rules?.[0]).toEqual({ action: "deny", source: "10.0.0.21" })
  // An address the list already turns away is offered the Allow.
  const refused = page.locator("[data-slot='rank-row']").filter({ hasText: "203.0.113.50" })
  await expect(refused.getByRole("button", { name: "Allow" })).toBeVisible()

  await page.route("**/api/v1/auth/session", (route) => json(route, viewer))
  await page.reload()
  await expect(page.locator("[data-slot='rank-row']")).toHaveCount(3)
  await expect(page.getByRole("button", { name: "Deny" })).toHaveCount(0)
})

test("pause, resume, duplicate and delete work from the stream page", async ({ page }) => {
  test.setTimeout(60_000)
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  const toggles: { path: string; enabled: boolean }[] = []
  await page.route(/\/api\/v1\/proxy\/streams\/[^/]+\/enabled$/, (route) => {
    toggles.push({
      path: new URL(route.request().url()).pathname,
      enabled: route.request().postDataJSON().enabled,
    })
    return json(route, { ...saved({ name: "x" }), listening: true, validation: { ok: true } })
  })
  const deletes = await onDelete(page, { name: "private-redis", reloaded: true })

  await page.goto("/proxy/streams/private-redis")
  await page.getByRole("button", { name: "More actions for private-redis" }).click()
  await page.getByRole("menuitem", { name: "Pause" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Pause and reload" }).click()
  await expect
    .poll(() => toggles.at(-1))
    .toEqual({
      path: "/api/v1/proxy/streams/private-redis/enabled",
      enabled: false,
    })

  // A paused stream's one command is Resume.
  await page.goto("/proxy/streams/old-bastion")
  await page.getByRole("button", { name: "Resume" }).first().click()
  await expect
    .poll(() => toggles.at(-1))
    .toEqual({
      path: "/api/v1/proxy/streams/old-bastion/enabled",
      enabled: true,
    })

  // Duplicate opens the New stream sheet on the same fields under a new name.
  await page.goto("/proxy/streams/private-redis")
  await page.getByRole("button", { name: "More actions for private-redis" }).click()
  await page.getByRole("menuitem", { name: "Duplicate" }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "private-redis-copy",
  )
  await expect(sheet.getByLabel("Forward to")).toHaveValue("10.0.0.9:6379")
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toHaveCount(0)

  await page.goto("/proxy/streams/minecraft?tab=clients")
  await expect(page.getByRole("tab", { name: /^Clients/ })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("navigation", { name: "Streams", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Previous|Next) stream$/ })).toHaveCount(0)
  const before = page.url()
  for (const key of ["Alt+ArrowDown", "Alt+ArrowUp"]) {
    await page.locator("body").press(key)
    await risen(page)
    expect(page.url()).toBe(before)
  }
  // Delete goes back to the list once the stream is gone.
  await page.goto("/proxy/streams/private-redis")
  await page.getByRole("button", { name: "More actions for private-redis" }).click()
  await page.getByRole("menuitem", { name: "Delete" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Delete and reload" }).click()
  await expect(page).toHaveURL(/\/proxy\/streams$/)
  expect(deletes).toEqual(["/api/v1/proxy/streams/private-redis"])
})

test("a stream keeps its full width, and Back restores the list filter", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  await page.goto("/proxy/streams")
  await page.getByRole("textbox", { name: "Search streams" }).fill("resolver")
  await page.locator('main a[href="/proxy/streams/resolver"]').first().click()
  await page.getByRole("tab", { name: /^Connected now/ }).click()
  await expect(page).toHaveURL(/\/proxy\/streams\/resolver\?tab=connections$/)
  // A UDP-only stream has no socket per client to list, and says why.
  await expect(page.getByText(/no connection per client to list/)).toBeVisible()
  await expect(page.getByRole("navigation", { name: "Streams" })).toHaveCount(0)
  await page.getByRole("main").getByRole("link", { name: "Streams", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "Search streams" })).toHaveValue("resolver")
})

test("Settings opens only when asked and bare addresses remember only reading views", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  const tab = (name: string) => page.getByRole("tab", { name, exact: true })
  await page.goto("/proxy/streams/postgres-replica")
  await tab("Settings").click()
  await expect(page).toHaveURL(/\/proxy\/streams\/postgres-replica\?tab=settings$/)
  await page.locator("body").press("Alt+ArrowDown")
  await risen(page)
  await expect(tab("Settings")).toHaveAttribute("aria-selected", "true")
  await page.goto("/proxy/streams/resolver")
  await expect(tab("Overview")).toHaveAttribute("aria-selected", "true")

  // A view that only reads is still remembered into the next stream opened.
  await tab("Clients").click()
  await expect(page).toHaveURL(/\?tab=clients$/)
  await page.goto("/proxy/streams/resolver")
  await expect(tab("Clients")).toHaveAttribute("aria-selected", "true")
})

test("n starts a stream and / finds the filter only while single-key shortcuts are on and nothing else owns the keyboard", async ({
  page,
}) => {
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  await page.goto("/proxy/streams")
  const search = page.getByRole("textbox", { name: "Search streams" })
  const sheet = page.getByRole("dialog")
  // A key that did nothing is only proven once the page has had the frames a
  // render it started would have taken.
  const painted = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
  await expect(search).toBeVisible()

  await page.locator("body").press("/")
  await expect(search).toBeFocused()
  await search.blur()
  await page.locator("body").press("n")
  await expect(sheet.getByRole("textbox", { name: "Name", exact: true })).toBeVisible()
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toHaveCount(0)

  // A menu that owns the keyboard keeps its letters.
  await page.getByRole("button", { name: "More actions for minecraft" }).click()
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("n")
  await painted()
  await expect(sheet).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)

  // With single-key shortcuts off, both are letters again.
  await page.evaluate(() => localStorage.setItem("jd.view.state.entry.keys.single", "false"))
  await page.reload()
  await expect(search).toBeVisible()
  await page.locator("body").press("/")
  await painted()
  await expect(search).not.toBeFocused()
  await page.locator("body").press("n")
  await painted()
  await expect(sheet).toHaveCount(0)
})

test("a stream that is not there says so, with the way back", async ({ page }) => {
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  await page.goto("/proxy/streams/nope")
  await expect(page.getByText("No stream called nope")).toBeVisible()
  await expect(page.getByRole("link", { name: "All streams" })).toHaveAttribute(
    "href",
    "/proxy/streams",
  )
})

test("a stream's page fits a phone, one pane", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockProxy(page, { included: true })
  await mockCarrying(page)
  for (const tab of ["", "?tab=clients", "?tab=connections", "?tab=settings"]) {
    await page.goto(`/proxy/streams/postgres-replica${tab}`)
    await expect(page.locator("[data-slot='host-identity']")).toBeVisible()
    await expect(page.getByRole("navigation", { name: "Streams" })).toBeHidden()
    expect(
      await page
        .locator("[data-slot='page']")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      `${tab} overflows`,
    ).toBe(true)
  }
})
