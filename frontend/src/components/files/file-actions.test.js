import { describe, expect, test } from "bun:test"
import { fileVerbs } from "./file-actions"
import { useFileManagerVerbs } from "./file-manager-verbs"

const folder = {
  name: "shop",
  path: "/srv/shop",
  isDir: true,
  size: 0,
  mode: "drwxr-xr-x",
  modTime: "2026-12-10T09:00:00Z",
}

const actions = {
  onOpen: () => {},
  onView: () => {},
  onEdit: () => {},
  onRename: () => {},
  onDuplicate: () => {},
  onCopy: () => {},
  onCut: () => {},
  onExtract: () => {},
  onPermissions: () => {},
  onDelete: () => {},
  onEditImage: () => {},
  starred: false,
  colour: "blue",
  onColour: () => {},
}

const keys = (groups) => groups.flat().map((verb) => verb.key)
const caps = (over) => ({ write: true, destruct: true, admin: true, terminal: true, ...over })

describe("a folder's menu", () => {
  test("offers a shell there only to a reader the terminal lets in", () => {
    // The terminal refuses an account without its capability, so the menu
    // offered a way in that went nowhere: a read-only account's, and an
    // administrator's whose role leaves the terminal out.
    expect(keys(fileVerbs(folder, caps(), actions))).toContain("shell")
    for (const without of [
      caps({ terminal: false }),
      { write: false, destruct: false, admin: false, terminal: false },
    ]) {
      const verbs = keys(fileVerbs(folder, without, actions))
      expect(verbs).not.toContain("shell")
      // Git is a read, and stays.
      expect(verbs).toContain("git")
    }
  })

  test("leaves the shell where it was: beside Git, after the downloads", () => {
    const groups = fileVerbs(folder, caps(), actions)
    const go = groups.find((group) => group.some((verb) => verb.key === "git"))
    expect(go.map((verb) => verb.key).slice(0, 2)).toEqual(["shell", "git"])
    expect(go[0]).toMatchObject({ href: "/terminal?cwd=%2Fsrv%2Fshop", internal: true })
    expect(go[1]).toMatchObject({ href: "/git?repo=%2Fsrv%2Fshop", internal: true })
    const downloads = groups.flat().filter((verb) => verb.download)
    expect(downloads.map((verb) => verb.key)).toEqual(["zip", "tgz"])
    for (const verb of downloads) expect(verb.href).toContain("&path=%2Fsrv%2Fshop")
  })

  test("a link that leaves a scoped folder never offers actions on its target", () => {
    const held = { ...actions, leaves: true, onDeleteForGood: () => {} }
    const groups = fileVerbs(folder, caps(), held)
    expect(keys(groups)).toEqual([
      "open",
      "path",
      "rename",
      "duplicate",
      "copy",
      "cut",
      "delete",
      "delete-permanently",
    ])
    expect(groups.at(-1)).toEqual([
      expect.objectContaining({ run: held.onDelete, danger: true, shortcut: "Del" }),
      expect.objectContaining({ run: held.onDeleteForGood, danger: true, shortcut: "⇧Del" }),
    ])
    expect(keys(fileVerbs(folder, caps({ write: false, destruct: false }), held))).toEqual([
      "open",
      "path",
    ])
  })

  test("the swatch and tick belong to the chosen folder colour", () => {
    let chosen
    const verbs = fileVerbs(folder, caps(), { ...actions, onColour: (colour) => (chosen = colour) })
    const colour = verbs.flat().find((verb) => verb.key === "colour")
    expect(colour.mark.props.colour).toBe("blue")
    const selected = colour.submenu.filter((item) => item.checked)
    expect(selected.map((item) => item.mark.props.colour)).toEqual(["blue"])
    colour.submenu.find((item) => item.label === "Green").run()
    expect(chosen).toBe("green")
  })
})

describe("the folder background and phone menus", () => {
  const context = {
    canWrite: true,
    here: folder,
    clipCount: 2,
    entries: [folder],
    view: "grid",
    tile: "md",
    sort: { key: "name", dir: "asc" },
    showHidden: false,
    paste: () => {},
  }

  test("the phone uses the same paste action and checks its current view and sort", () => {
    let sort
    const { background, more } = useFileManagerVerbs({
      ...context,
      setSort: (next) => (sort = next),
    })
    const action = (key) => more.flat().find((verb) => verb.key === key)
    expect(background.flat().find((verb) => verb.key === "paste")).toMatchObject({
      shortcut: "⌃V",
      run: context.paste,
    })
    expect(action("paste").run).toBe(context.paste)
    expect(action("paste").shortcut).toBeUndefined()
    expect(
      action("view")
        .submenu.filter((verb) => verb.checked)
        .map((verb) => verb.key),
    ).toEqual(["view-grid", "tile-md"])
    action("sort")
      .submenu.find((verb) => verb.checked)
      .run()
    expect(sort).toEqual({ key: "name", dir: "desc" })
  })

  test("a read-only embed keeps Open in Files without exposing write actions", () => {
    const filesHref = "/files?path=%2Fsrv%2Fshop"
    const { background, more } = useFileManagerVerbs({
      ...context,
      canWrite: false,
      scoped: true,
      filesHref,
    })
    for (const groups of [background, more]) {
      expect(groups.flat().find((verb) => verb.key === "open-in-files")).toMatchObject({
        internal: true,
        href: filesHref,
      })
      for (const key of ["upload", "paste", "star", "colour", "colour-all"]) {
        expect(keys(groups)).not.toContain(key)
      }
    }
  })
})
